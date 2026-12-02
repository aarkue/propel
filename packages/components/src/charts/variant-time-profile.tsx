import { Checkbox, SegmentedControl, Slider, Text, usePagedList } from "@r4pm/components/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlotParams } from "react-plotly.js";
import { useViewSetting } from "../viewer/view-state";
import { ErrorState } from "../feedback/ErrorState";
import { LoadingState } from "../feedback/LoadingState";
import { flattenColor, hexTriple, softBadgeStyle } from "../dfg/util/colors";
import { useColorOf, useViewerConfig } from "../viewer/viewer-config";
import { ThemedPlot as Plot, usePlotColors } from "./themed-plot";
import {
  type CaseSort,
  type CaseTimeCurve,
  pickTimeUnit,
  type StepTimeStats,
  type VariantPageRequest,
  type VariantSort,
  type VariantSummary,
  type VariantTimingLoaders,
  type VariantTimingPage,
} from "./variant-time-profile-data";
import { histogramTopMs } from "./variant-time-profile-distributions";
import { CasePicker, VariantPicker } from "./variant-time-profile-pickers";
import {
  CHEVRON_HEIGHT,
  chevronAxis,
  independenceLines,
  type DistributionShape,
  distributionTraces,
  firstStepAtZero,
  type GapAnchor,
} from "./variant-time-profile-traces";

// Radix indigo-9 for the variant's distribution, orange-10 for the overlaid case (validated pair).
const COLOR_VARIANT = "#3E63DD";
const COLOR_CASE = "#EF5F00";
const SHAPES: readonly DistributionShape[] = ["bars", "curve", "strip", "cases"];
const ANCHORS: readonly GapAnchor[] = ["zero", "predecessor"];

function Toggle({
  checked,
  onChange,
  label,
  disabled,
  title,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <Text
      as="label"
      size="1"
      title={title}
      color={disabled ? "gray" : undefined}
      style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
    >
      <Checkbox
        size="1"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v === true)}
      />
      {label}
    </Text>
  );
}

/** The fewest cases a bin needs to be drawn as part of a distribution; sparser bins' cases are
 *  drawn one by one. Applied on release, as every distribution is redrawn. */
function MinCasesSlider({
  value,
  max,
  onChange,
}: {
  value: number;
  max: number;
  onChange: (n: number) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  // Radix reports a key press's change after its commit, so the drag ends when the value arrives.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on each new value
  useEffect(() => setDrag(null), [value]);
  const shown = drag ?? value;
  return (
    <Text
      as="label"
      size="1"
      title="Bins with fewer cases are left out of the distributions (bars, curves, strips and the reference alike); their cases are drawn one by one instead"
      style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
    >
      Single cases below
      <Slider
        size="1"
        style={{ width: 90 }}
        min={1}
        max={max}
        step={1}
        value={[shown]}
        onValueChange={([n]) => setDrag(n)}
        onValueCommit={([n]) => {
          if (n !== value) onChange(n);
          else setDrag(null);
        }}
        aria-label="Fewest cases per bin"
      />
      <span style={{ minWidth: "2ch", textAlign: "right" }}>{shown}</span>
    </Text>
  );
}

function defaultFormat(ms: number): string {
  const u = pickTimeUnit(ms);
  return `${Math.round((ms / u.ms) * 10) / 10} ${u.label}`;
}

/** `css` (e.g. a `color-mix` with `Canvas`) as an `rgb()` Plotly takes, resolved inside `host` so
 *  system colors and tokens follow its theme. `fallback` outside the DOM or when unparseable. */
function resolveColor(host: HTMLElement | null, css: string, fallback: string): string {
  if (!host || typeof getComputedStyle === "undefined") return fallback;
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.style.color = css;
  host.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const rgb = computed.match(/^rgba?\(([^)]+)\)/);
  if (rgb) return computed;
  const srgb = computed.match(/^color\(srgb\s+([^)]+)\)/);
  if (!srgb) return fallback;
  const [r, g, b, a = 1] = srgb[1]
    .split(/[\s/]+/)
    .filter(Boolean)
    .map(Number);
  if ([r, g, b, a].some(Number.isNaN)) return fallback;
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

/** Plot margins left and right, for the chevrons' width. */
const MARGIN_X = 64 + 16;
const THEME_COLORS = { font: "--gray-12" } as const;

/** Width of `el` in px, kept current; follows a new element when the container mounts again. */
function useWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(800);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth || 800));
    ro.observe(el);
    setWidth(el.clientWidth || 800);
    return () => ro.disconnect();
  }, [el]);
  return width;
}

/** Latest result of `run`, re-run when `deps` change. Keeps the previous data while loading and
 *  drops results of superseded runs. */
function useLatestAsync<T>(run: (() => Promise<T>) | null, deps: readonly unknown[]) {
  const [state, setState] = useState<{ data?: T; loading: boolean; error: unknown }>({
    loading: false,
    error: null,
  });
  const runRef = useRef(run);
  runRef.current = run;
  // `deps` is the caller's re-run key.
  useEffect(() => {
    const current = runRef.current;
    if (!current) return setState({ loading: false, error: null });
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    current().then(
      (data) => live && setState({ data, loading: false, error: null }),
      (error) => live && setState((s) => ({ ...s, loading: false, error })),
    );
    return () => {
      live = false;
    };
  }, [...deps]);
  return state;
}

const lastOf = (xs: number[]) => xs[xs.length - 1] ?? 0;
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string");
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;
const VARIANT_SORTS: readonly VariantSort[] = [
  "Frequency",
  "SlowestFirst",
  "FastestFirst",
  "LongestFirst",
  "ShortestFirst",
];
const CASE_SORTS: readonly CaseSort[] = ["LogOrder", "FastestFirst", "SlowestFirst"];

export type VariantTimeProfileChartProps = VariantTimingLoaders;

/** Schwanen-Küsters plot: per variant, the elapsed time since case start at each step as median and
 *  mean, with each step's distribution (bars, curve, strip or every case), the transition time to
 *  the next step and the reference for independent transitions; optionally with one case overlaid.
 *  Hosts without distributions get percentile bands instead. For data already in memory, use
 *  `inMemoryVariantTiming` as the loaders. */
export function VariantTimeProfileChart({ loadVariants, loadProfile }: VariantTimeProfileChartProps) {
  const fmt = useViewerConfig({}).format?.duration ?? defaultFormat;
  const activityColor = useColorOf("activity");
  const theme = usePlotColors(THEME_COLORS);
  // The plot's container. State, not a ref: the chip colors resolve inside it, so the chevrons are
  // redrawn once it exists, and its width is followed to a new one after a remount.
  const [plotEl, setPlotEl] = useState<HTMLDivElement | null>(null);
  const plotWidth = Math.max(100, useWidth(plotEl) - MARGIN_X);
  // Stored settings may come from an older version of this chart, so each is checked before use.
  const [storedActivities, setActivities] = useViewSetting<unknown>("variant", null);
  const [storedVariantSort, setVariantSort] = useViewSetting<unknown>("variantSort", "Frequency");
  const [storedCaseId, setCaseId] = useViewSetting<unknown>("case", null);
  const [storedCaseSort, setCaseSort] = useViewSetting<unknown>("caseSort", "LogOrder");
  const activities = isStringArray(storedActivities) ? storedActivities : null;
  const variantSort = oneOf(storedVariantSort, VARIANT_SORTS, "Frequency");
  const caseId = typeof storedCaseId === "string" ? storedCaseId : null;
  const caseSort = oneOf(storedCaseSort, CASE_SORTS, "LogOrder");
  const [showMean, setShowMean] = useViewSetting("mean", true);
  // Only for hosts without distributions, which show percentile bands instead.
  const [showBands, setShowBands] = useViewSetting("bands", true);
  const [showElapsed, setShowElapsed] = useViewSetting("distElapsed", true);
  const [showGap, setShowGap] = useViewSetting("distGap", true);
  const [showReference, setShowReference] = useViewSetting("distReference", true);
  const [storedShape, setShape] = useViewSetting<unknown>("distShape", "bars");
  const [storedAnchor, setAnchor] = useViewSetting<unknown>("gapAnchor", "zero");
  const shape = oneOf(storedShape, SHAPES, "bars");
  const anchor = oneOf(storedAnchor, ANCHORS, "zero");
  // Null until moved: then the host's default applies.
  const [storedMinCases, setMinCases] = useViewSetting<unknown>("minBinCases", null);
  const [meta, setMeta] = useState<Omit<VariantTimingPage, "total" | "rows"> | null>(null);
  const [overlay, setOverlay] = useState<CaseTimeCurve | null>(null);
  // Position of `overlay` in `caseSort` order, for prev/next. -1 when unknown.
  const [caseIndex, setCaseIndex] = useState(-1);
  const actsKey = activities?.join("\u0000") ?? "";

  const fetchVariants = useCallback(
    async (req: VariantPageRequest) => {
      const page = await loadVariants(req);
      setMeta({
        num_variants: page.num_variants,
        num_timed_cases: page.num_timed_cases,
        num_untimed_cases: page.num_untimed_cases,
      });
      return page;
    },
    [loadVariants],
  );
  const variants = usePagedList<VariantSummary>({
    load: (r) => fetchVariants({ ...r, sort: variantSort }),
    deps: [fetchVariants, variantSort],
  });

  const selectVariant = (acts: string[]) => {
    setActivities(acts);
    setCaseId(null);
    setOverlay(null);
    setCaseIndex(-1);
  };

  const profileState = useLatestAsync(
    activities
      ? () =>
          loadProfile({
            activities,
            variant_sort: variantSort,
            case_query: "",
            case_sort: "LogOrder",
            case_offset: 0,
            case_limit: 0,
            focus_case: null,
          })
      : null,
    [loadProfile, actsKey, variantSort],
  );
  const profile = profileState.data?.activities.join("\u0000") === actsKey ? profileState.data : undefined;
  // The slider reaches up to the largest minimum the host lists single cases for. Without such a
  // list (hosts before the minimum) there is no minimum and no slider.
  // Hosts without unit counts have no view without bins.
  const hasUnits = profile?.case_unit_ms !== undefined;
  // Hosts without distributions get percentile bands, and none of the distributions' controls.
  const hasDistributions = !profile || (profile.distributions?.length ?? 0) > 0;
  const drawnShape = shape === "cases" && profile && !hasUnits ? "bars" : shape;
  const singlesBelow = profile?.singles_below ?? 0;
  const minCases =
    singlesBelow <= 1
      ? (profile?.min_bin_cases ?? 0)
      : typeof storedMinCases === "number" && Number.isFinite(storedMinCases)
        ? Math.min(singlesBelow, Math.max(1, Math.round(storedMinCases)))
        : Math.min(singlesBelow, profile?.min_bin_cases ?? 0);

  // Start on the most frequent variant, and fall back to it when the stored one is not in this log.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check only when the inputs change
  useEffect(() => {
    if (activities && !(profileState.data === null && !profileState.loading)) return;
    let live = true;
    fetchVariants({ query: "", sort: "Frequency", offset: 0, limit: 1 }).then((p) => {
      if (live && p.rows[0]) selectVariant(p.rows[0].activities);
    });
    return () => {
      live = false;
    };
  }, [actsKey, profileState.data, profileState.loading, fetchVariants]);

  const cases = usePagedList<CaseTimeCurve>({
    load: async (r) => {
      if (!activities) return { total: 0, rows: [] };
      const p = await loadProfile({
        activities,
        variant_sort: "Frequency",
        case_query: r.query,
        case_sort: caseSort,
        case_offset: r.offset,
        case_limit: r.limit,
        focus_case: null,
      });
      return { total: p?.cases_total ?? 0, rows: p?.cases ?? [] };
    },
    deps: [loadProfile, actsKey, caseSort],
  });

  // Stored settings keep only the case id. Load its curve and position so prev/next continue from it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check only when the inputs change
  useEffect(() => {
    if (!activities || !caseId) return;
    let live = true;
    loadProfile({
      activities,
      variant_sort: "Frequency",
      case_query: "",
      case_sort: caseSort,
      case_offset: 0,
      case_limit: 1,
      focus_case: caseId,
    }).then((p) => {
      if (!live) return;
      const hit = p?.cases[0];
      if (hit) {
        setOverlay(hit);
        setCaseIndex(p?.focus_index ?? -1);
      } else {
        setCaseId(null);
        setOverlay(null);
        setCaseIndex(-1);
      }
    });
    return () => {
      live = false;
    };
  }, [actsKey, caseId, caseSort, loadProfile]);

  const stepVariant = (delta: -1 | 1) => {
    if (!profile) return;
    fetchVariants({ query: "", sort: variantSort, offset: profile.sort_position + delta, limit: 1 }).then(
      (p) => p.rows[0] && selectVariant(p.rows[0].activities),
    );
  };
  const stepCase = (delta: -1 | 1) => {
    if (!activities) return;
    const index = caseIndex < 0 ? 0 : caseIndex + delta;
    loadProfile({
      activities,
      variant_sort: "Frequency",
      case_query: "",
      case_sort: caseSort,
      case_offset: index,
      case_limit: 1,
      focus_case: null,
    }).then((p) => {
      const c = p?.cases[0];
      if (!c) return;
      setOverlay(c);
      setCaseId(c.case_id);
      setCaseIndex(index);
    });
  };

  // The traces depend on the data and the view settings; the chevrons below the plot also on its
  // width and the theme. Kept apart, so resizing redraws only the chevrons.
  const drawn = useMemo(() => {
    if (!profile || profile.steps.length === 0) return null;
    const variant = profile;
    const x = variant.steps.map((_, i) => i);
    // The scale depends on the variant alone, so toggling a distribution or picking a case never
    // rescales it. A case above the range is clipped to the top edge and marked there. The
    // distributions cover exactly this range, so they line up with the axis.
    const topMs = variant.histogram_top_ms ?? histogramTopMs(variant.steps);
    const unit = pickTimeUnit(topMs);
    const y = (ms: number) => ms / unit.ms;
    const pick = (k: keyof StepTimeStats) => variant.steps.map((s) => y(s[k]));
    const dists = variant.distributions ?? [];
    const firstAtZero = firstStepAtZero(variant.steps);
    // Each step's activity color as `#rrggbb`, as the activity chips show it.
    const hexes = variant.activities.map((a) => flattenColor(activityColor(a)));
    const cases = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "case" : "cases"}`;
    // Per step, in the order drawn around its axis: the time since case start (left, with how it
    // compares to the independent reference), then the transition to the next step (right).
    const hover = variant.steps.map((s, i) => {
      const d = dists[i];
      const g = d?.gap;
      let text = `<b>${i + 1}. ${variant.activities[i]}</b>`;
      if (i === 0 && firstAtZero) text += "<br>case start";
      else {
        text +=
          `<br>since case start: median ${fmt(s.median_ms)}, mean ${fmt(s.mean_ms)}` +
          `<br>25-75%: ${fmt(s.p25_ms)} - ${fmt(s.p75_ms)}` +
          `<br>10-90%: ${fmt(s.p10_ms)} - ${fmt(s.p90_ms)}`;
        if (d?.elapsed_above) text += `<br>${cases(d.elapsed_above)} above the axis`;
      }
      if (i > 0) {
        const predecessor = `${i}. ${variant.activities[i - 1]}`;
        if (g?.out_of_order)
          text += `<br>${cases(g.out_of_order)} here before ${predecessor} (events out of time order)`;
        for (const line of independenceLines({
          spearman: g?.spearman,
          iqrRatio: g?.iqr_ratio,
          p25: s.p25_ms,
          p75: s.p75_ms,
          iqr: g?.actual_iqr_ms,
          // The cases the distributions come from (in memory, maybe a sample): each is in a bin or above.
          numCases: d ? d.elapsed.reduce((n, c) => n + c, d.elapsed_above) : variant.num_cases,
          predecessor,
          dashed: showElapsed && showReference,
          fmt,
        }))
          text += `<br>${line}`;
      }
      const next = dists[i + 1]?.gap;
      if (next) {
        text +=
          `<br><br>to ${variant.activities[i + 1]}: median ${fmt(next.median_ms)}` +
          `<br>25-75%: ${fmt(next.p25_ms)} - ${fmt(next.p75_ms)}`;
        // Anchored at this step's median, bins can also leave the range at the top.
        const base = anchor === "predecessor" ? s.median_ms : 0;
        const h = topMs / next.histogram.length;
        const beyond = next.histogram.reduce((n, c, b) => (base + b * h >= topMs ? n + c : n), next.above);
        if (showGap && beyond > 0) text += `<br>${cases(beyond)} beyond the axis`;
      }
      return text;
    });
    // Hosts without distributions: the percentile bands instead.
    const band = (lo: keyof StepTimeStats, hi: keyof StepTimeStats, name: string, alpha: number) => [
      {
        type: "scatter" as const,
        mode: "lines" as const,
        x,
        y: pick(lo),
        line: { width: 0 },
        hoverinfo: "skip" as const,
        showlegend: false,
        legendgroup: name,
      },
      {
        type: "scatter" as const,
        mode: "lines" as const,
        x,
        y: pick(hi),
        line: { width: 0 },
        fill: "tonexty" as const,
        fillcolor: `rgba(62, 99, 221, ${alpha})`,
        hoverinfo: "skip" as const,
        name,
        legendgroup: name,
      },
    ];
    const traces: PlotParams["data"] = [
      ...(dists.length === 0 && showBands
        ? [...band("p10_ms", "p90_ms", "10-90%", 0.12), ...band("p25_ms", "p75_ms", "25-75%", 0.22)]
        : []),
      ...distributionTraces({
        steps: variant.steps,
        distributions: dists,
        topMs,
        y,
        shape: drawnShape,
        showElapsed,
        showGap,
        showReference,
        anchor,
        fmt,
        overlay: overlay?.elapsed_ms,
        resolutionMs: variant.time_resolution_ms,
        activities: variant.activities,
        stepColors: hexes.map((hex) => hexTriple(hex).join(", ")),
        minBinCases: minCases,
        caseUnitMs: variant.case_unit_ms,
      }),
      {
        type: "scatter",
        mode: "lines+markers",
        x,
        y: pick("median_ms"),
        name: "Median",
        line: { color: COLOR_VARIANT, width: 2 },
        marker: { color: COLOR_VARIANT, size: 8 },
        text: hover,
        hovertemplate: "%{text}<extra></extra>",
      },
      ...(showMean
        ? [
            {
              type: "scatter" as const,
              mode: "lines" as const,
              x,
              y: pick("mean_ms"),
              name: "Mean",
              line: { color: COLOR_VARIANT, width: 2, dash: "dash" as const },
              hoverinfo: "skip" as const,
            },
          ]
        : []),
      ...(overlay
        ? [
            {
              type: "scatter" as const,
              mode: "lines+markers" as const,
              x,
              y: overlay.elapsed_ms.map((ms) => y(Math.min(ms, topMs))),
              name: `Case ${overlay.case_id}`,
              line: { color: COLOR_CASE, width: 2 },
              marker: {
                color: COLOR_CASE,
                size: overlay.elapsed_ms.map((ms) => (ms > topMs ? 12 : 8)),
                symbol: overlay.elapsed_ms.map((ms) => (ms > topMs ? "triangle-up" : "circle")),
              },
              cliponaxis: false,
              text: overlay.elapsed_ms.map((ms) => fmt(ms)),
              hovertemplate: `case ${overlay.case_id}: %{text}<extra></extra>`,
            },
          ]
        : []),
    ];
    return { traces, activities: variant.activities, x, topMs, unit };
  }, [
    profile,
    overlay,
    showMean,
    showBands,
    showElapsed,
    showGap,
    showReference,
    drawnShape,
    anchor,
    minCases,
    fmt,
    activityColor,
  ]);

  // The variant picker's chip colors, resolved in this theme inside the plot's container.
  const chipActivities = drawn?.activities;
  const chips = useMemo(
    () =>
      (chipActivities ?? []).map((a) => {
        const soft = softBadgeStyle(activityColor(a));
        return {
          fill: resolveColor(plotEl, String(soft.backgroundColor), "rgba(128, 128, 128, 0.2)"),
          ink: resolveColor(plotEl, String(soft.color), theme.font),
        };
      }),
    // `theme.font` changes with the theme, which also changes what `Canvas` resolves to.
    [chipActivities, activityColor, plotEl, theme.font],
  );

  const plot = useMemo(() => {
    if (!drawn) return null;
    const { activities: steps, x, topMs, unit } = drawn;
    const chevrons = chevronAxis(steps, chips, plotWidth / steps.length);
    const layout: PlotParams["layout"] = {
      autosize: true,
      margin: { t: 32, b: 96, l: 64, r: 16 },
      // Closest, so each bin of a distribution can carry its own hover.
      hovermode: "closest",
      // Left-aligned also where the label flips left of its point (the last step): the hovers'
      // lines are indented and headed, and read like a list.
      hoverlabel: { align: "left" },
      legend: { orientation: "h", y: 1.02, yanchor: "bottom", x: 0, font: { size: 11 } },
      // The steps are labeled by the variant's chevrons below the plot, not by tick labels.
      shapes: chevrons.shapes as PlotParams["layout"]["shapes"],
      annotations: chevrons.annotations as PlotParams["layout"]["annotations"],
      xaxis: {
        range: [-0.5, steps.length - 0.5],
        tickvals: x,
        showticklabels: false,
        title: { text: "Step in variant", standoff: CHEVRON_HEIGHT + 14 },
        automargin: true,
        zeroline: false,
      },
      yaxis: {
        title: { text: `Time since case start (${unit.label})` },
        range: [0, topMs / unit.ms],
        automargin: true,
      },
    };
    return { traces: drawn.traces, layout };
  }, [drawn, chips, plotWidth]);

  if (meta && meta.num_variants === 0) {
    return (
      <div style={{ padding: 16 }}>
        <Text size="2" color="gray">
          No cases with timestamps on every event.
          {meta.num_untimed_cases > 0 && ` (${meta.num_untimed_cases.toLocaleString("en")} cases skipped)`}
        </Text>
      </div>
    );
  }
  const error = profileState.error ?? variants.error;
  const selected: VariantSummary | null = profile
    ? {
        rank: profile.rank,
        activities: profile.activities,
        num_cases: profile.num_cases,
        median_total_ms: lastOf(profile.steps.map((s) => s.median_ms)),
        matched: [],
      }
    : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", minHeight: 240 }}>
      <div
        data-export-ignore
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px 12px",
          flexWrap: "wrap",
          padding: "4px 8px",
        }}
      >
        <div style={{ display: "flex", width: "100%", minWidth: 0 }}>
          <VariantPicker
            list={variants}
            selected={selected}
            onSelect={(v) => selectVariant(v.activities)}
            sort={variantSort}
            onSortChange={setVariantSort}
            totalCases={meta?.num_timed_cases ?? 0}
            numVariants={meta?.num_variants ?? 0}
            fmt={fmt}
            onStep={stepVariant}
            canStep={{
              prev: !!profile && profile.sort_position > 0,
              next: !!profile && !!meta && profile.sort_position + 1 < meta.num_variants,
            }}
          />
        </div>
        <CasePicker
          list={cases}
          steps={profile?.steps ?? []}
          numCases={profile?.num_cases ?? 0}
          selected={overlay}
          onSelect={(c, index) => {
            setOverlay(c);
            setCaseId(c?.case_id ?? null);
            setCaseIndex(cases.query.trim() || !c ? -1 : index);
          }}
          sort={caseSort}
          onSortChange={(s) => {
            setCaseSort(s);
          }}
          fmt={fmt}
          onStep={stepCase}
          canStep={{
            prev: caseIndex > 0,
            next: !!profile && caseIndex + 1 < profile.num_cases,
          }}
        />
        <Toggle checked={showMean} onChange={setShowMean} label="Mean" />
        {hasDistributions ? (
          <>
            <Toggle checked={showElapsed} onChange={setShowElapsed} label="Since case start" />
            <Toggle
              checked={showReference}
              onChange={setShowReference}
              disabled={!showElapsed}
              label="Independent reference"
              title="Where the step would be if its duration did not depend on the time before it: the predecessor's times convolved with this step's durations"
            />
            <Toggle checked={showGap} onChange={setShowGap} label="Transition time" />
            {showGap && (
              <SegmentedControl.Root
                size="1"
                value={anchor}
                onValueChange={(v) => setAnchor(v)}
                title="Where the transition time to the next step starts"
              >
                <SegmentedControl.Item value="zero">From 0</SegmentedControl.Item>
                <SegmentedControl.Item value="predecessor">From step median</SegmentedControl.Item>
              </SegmentedControl.Root>
            )}
            {/* The shape drawn: a stored "cases" shows as bars on hosts without unit counts. */}
            <SegmentedControl.Root size="1" value={drawnShape} onValueChange={(v) => setShape(v)}>
              <SegmentedControl.Item value="bars">Bars</SegmentedControl.Item>
              <SegmentedControl.Item value="curve">Curve</SegmentedControl.Item>
              <SegmentedControl.Item value="strip">Strip</SegmentedControl.Item>
              {(!profile || hasUnits) && (
                <SegmentedControl.Item
                  value="cases"
                  title="Every case at its time unit (a day, an hour, ...), no bins"
                >
                  Cases
                </SegmentedControl.Item>
              )}
            </SegmentedControl.Root>
            {singlesBelow > 1 && drawnShape !== "cases" && (showElapsed || showGap) && (
              <MinCasesSlider value={minCases} max={singlesBelow} onChange={setMinCases} />
            )}
          </>
        ) : (
          <Toggle checked={showBands} onChange={setShowBands} label="Percentile bands" />
        )}
        {meta && (
          <Text size="1" color="gray">
            {meta.num_variants.toLocaleString("en")} variants, {meta.num_timed_cases.toLocaleString("en")}{" "}
            cases
            {meta.num_untimed_cases > 0 &&
              `, ${meta.num_untimed_cases.toLocaleString("en")} without timestamps skipped`}
          </Text>
        )}
      </div>
      <div
        ref={setPlotEl}
        style={{ flex: 1, minHeight: 0, position: "relative", opacity: profileState.loading ? 0.6 : 1 }}
      >
        {error ? (
          <ErrorState error={error} />
        ) : plot ? (
          <Plot
            data={plot.traces}
            layout={plot.layout}
            config={{ displaylogo: false, displayModeBar: false, responsive: true }}
            style={{ width: "100%", height: "100%" }}
            useResizeHandler
          />
        ) : (
          <LoadingState label="computing variant timing" slowAfterMs={8000} />
        )}
      </div>
    </div>
  );
}
