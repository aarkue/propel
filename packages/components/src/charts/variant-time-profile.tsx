import { SegmentedControl, Separator, Text, Tooltip, usePagedList } from "@r4pm/components/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PiInfo } from "react-icons/pi";
import type { PlotParams } from "react-plotly.js";
import type { ControlsProps } from "../viewer/loadable";
import { isFixedControl, useControls } from "../viewer/view-state";
import { ErrorState } from "../feedback/ErrorState";
import { LoadingState } from "../feedback/LoadingState";
import { flattenColor, hexTriple, parseComputedColor, softBadgeStyle } from "../dfg/util/colors";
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
const SHAPE_LABEL: Record<DistributionShape, string> = {
  bars: "Bars",
  curve: "Curve",
  strip: "Strip",
  cases: "Cases",
};
const ANCHORS: readonly GapAnchor[] = ["zero", "predecessor"];

function defaultFormat(ms: number): string {
  const u = pickTimeUnit(ms);
  return `${Math.round((ms / u.ms) * 10) / 10} ${u.label}`;
}

/** `css` (e.g., a `color-mix` with `Canvas`) as an `rgb()` Plotly takes, resolved inside `host` so
 *  system colors and tokens follow its theme. `fallback` outside the DOM or when unparseable. */
function resolveColor(host: HTMLElement | null, css: string, fallback: string): string {
  if (!host || typeof getComputedStyle === "undefined") return fallback;
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.style.color = css;
  host.appendChild(probe);
  const rgba = parseComputedColor(getComputedStyle(probe).color);
  probe.remove();
  if (!rgba) return fallback;
  const [r, g, b, a] = rgba;
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`;
}

/** Row label, at the height of the first line of controls when the row wraps. */
function RowLabel({ children, title }: { children: string; title?: string }) {
  return (
    <Text size="1" weight="medium" color="gray" title={title} style={{ lineHeight: "32px" }}>
      {children}
    </Text>
  );
}

/** A labeled control with an explanation when hovering its label. */
function Option({ label, help, children }: { label: string; help: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
      <Tooltip content={help}>
        <Text
          size="1"
          color="gray"
          style={{ display: "inline-flex", alignItems: "center", gap: 3, cursor: "help" }}
        >
          {label}
          <PiInfo />
        </Text>
      </Tooltip>
      {children}
    </div>
  );
}

type Legend = { legendgroup?: string; name?: string; showlegend?: boolean };
/** What a legend click hides: the trace's legend group, or the trace alone. */
const legendKey = (t: unknown) => (t as Legend | undefined)?.legendgroup ?? (t as Legend | undefined)?.name;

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

/** The selection and display settings of the variant time profile. Also its view-state keys. */
export interface VariantTimeProfileControls {
  /** The variant shown, by its activities; null for the most frequent. Default null. */
  variant: string[] | null;
  /** Order of the variant list. Default "Frequency". */
  variantSort: VariantSort;
  /** The overlaid case; null for none. Default null. */
  case: string | null;
  /** Order of the case list. Default "LogOrder". */
  caseSort: CaseSort;
  /** Legend groups hidden by a click on their entry. Default none. */
  hiddenSeries: string[];
  /** How each step's distribution is drawn. Default "bars". */
  distShape: DistributionShape;
  /** What the transition times are measured from. Default "zero". */
  gapAnchor: GapAnchor;
}

export const DEFAULT_VARIANT_TIME_PROFILE_CONTROLS: VariantTimeProfileControls = {
  variant: null,
  variantSort: "Frequency",
  case: null,
  caseSort: "LogOrder",
  hiddenSeries: [],
  distShape: "bars",
  gapAnchor: "zero",
};

/** Props of {@link VariantTimeProfileChart}: the loaders (for in-memory data,
 *  `inMemoryVariantTiming(...)`) and the typed controls. View-state keys: the fields of
 *  {@link VariantTimeProfileControls}. One `ViewStateProvider` serves one view. */
export type VariantTimeProfileChartProps = VariantTimingLoaders & ControlsProps<VariantTimeProfileControls>;

/** Schwanen-Kuesters plot: per variant, the elapsed time since case start at each step as median,
 *  mean and percentile bands, with each step's distribution (bars, curve, strip or every case), the transition time to
 *  the next step and the reference for independent transitions; optionally with one case overlaid.
 *  Hosts without distributions get only the bands. For data already in memory, use
 *  `inMemoryVariantTiming` as the loaders. */
export function VariantTimeProfileChart({
  loadVariants,
  loadProfile,
  controls: controlled,
  onControlsChange,
  defaultControls,
}: VariantTimeProfileChartProps) {
  const fmt = useViewerConfig({}).format?.duration ?? defaultFormat;
  const activityColor = useColorOf("activity");
  const theme = usePlotColors(THEME_COLORS);
  // The plot's container. State, not a ref: the chip colors resolve inside it, so the chevrons are
  // redrawn once it exists, and its width is followed to a new one after a remount.
  const [plotEl, setPlotEl] = useState<HTMLDivElement | null>(null);
  const plotWidth = Math.max(100, useWidth(plotEl) - MARGIN_X);
  const [controls, setControls] = useControls(DEFAULT_VARIANT_TIME_PROFILE_CONTROLS, {
    controls: controlled,
    onControlsChange,
    defaultControls,
  });
  const fixed = (k: keyof VariantTimeProfileControls) => isFixedControl(controlled, onControlsChange, k);
  // Stored settings may come from an older version of this chart, so each is checked before use.
  const {
    variant: storedActivities,
    variantSort: storedVariantSort,
    case: storedCaseId,
    caseSort: storedCaseSort,
    hiddenSeries: storedHidden,
    distShape: storedShape,
    gapAnchor: storedAnchor,
  } = controls as { [K in keyof VariantTimeProfileControls]: unknown };
  const setVariantSort = (variantSort: VariantSort) => setControls({ variantSort });
  const setCaseId = (caseId: string | null) => setControls({ case: caseId });
  const setCaseSort = (caseSort: CaseSort) => setControls({ caseSort });
  const setHidden = (hiddenSeries: string[]) => setControls({ hiddenSeries });
  const setShape = (v: string) => setControls({ distShape: v as DistributionShape });
  const setAnchor = (v: string) => setControls({ gapAnchor: v as GapAnchor });
  const activities = isStringArray(storedActivities) ? storedActivities : null;
  const variantSort = oneOf(storedVariantSort, VARIANT_SORTS, "Frequency");
  const caseId = typeof storedCaseId === "string" ? storedCaseId : null;
  const caseSort = oneOf(storedCaseSort, CASE_SORTS, "LogOrder");
  // Legend groups (or names) hidden by a click on their legend entry.
  const hidden = isStringArray(storedHidden) ? storedHidden : [];
  const shape = oneOf(storedShape, SHAPES, "bars");
  const anchor = oneOf(storedAnchor, ANCHORS, "zero");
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
    setControls({ variant: acts, case: null });
    setOverlay(null);
    setCaseIndex(-1);
  };

  const profileState = useLatestAsync(
    activities
      ? () =>
          loadProfile({
            activities,
            variant_sort: "Frequency",
            case_query: "",
            case_sort: "LogOrder",
            case_offset: 0,
            case_limit: 0,
            focus_case: null,
          })
      : null,
    [loadProfile, actsKey],
  );
  const profile = profileState.data?.activities.join("\u0000") === actsKey ? profileState.data : undefined;
  // The position in the chosen sort comes from a separate request for one case. A sort change then
  // does not reload the distributions.
  const positionState = useLatestAsync(
    activities
      ? () =>
          loadProfile({
            activities,
            variant_sort: variantSort,
            case_query: "",
            case_sort: "LogOrder",
            case_offset: 0,
            case_limit: 1,
            focus_case: null,
          })
      : null,
    [loadProfile, actsKey, variantSort],
  );
  const sortPosition =
    positionState.data?.activities.join("\u0000") === actsKey ? positionState.data.sort_position : undefined;
  // Hosts without unit counts have no view without bins.
  const hasUnits = profile?.case_unit_ms !== undefined;
  // Hosts without distributions get none of the distributions' controls.
  const hasDistributions = !profile || (profile.distributions?.length ?? 0) > 0;
  const drawnShape = shape === "cases" && profile && !hasUnits ? "bars" : shape;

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
    if (sortPosition === undefined) return;
    fetchVariants({ query: "", sort: variantSort, offset: sortPosition + delta, limit: 1 }).then(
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
        if (beyond > 0) text += `<br>${cases(beyond)} above the axis`;
      }
      return text;
    });
    // Shapes in the "between" layer, below every trace (Strip's heatmaps included), with an empty
    // stand-in trace for the legend entry.
    const bandOf = (lo: keyof StepTimeStats, hi: keyof StepTimeStats, name: string, alpha: number) => {
      const fillcolor = `rgba(62, 99, 221, ${alpha})`;
      const [los, his] = [pick(lo), pick(hi)];
      const corners = [
        ...x.map((xi, i) => `${xi},${los[i]}`),
        ...x.map((xi, i) => `${xi},${his[i]}`).reverse(),
      ];
      return {
        shape: {
          type: "path",
          path: `M ${corners.join(" L ")} Z`,
          fillcolor,
          line: { width: 0 },
          layer: "between",
          name,
        },
        legend: {
          type: "scatter" as const,
          mode: "lines" as const,
          x: [null],
          y: [null],
          fill: "toself" as const,
          fillcolor,
          line: { width: 0 },
          hoverinfo: "skip" as const,
          name,
          legendgroup: name,
        },
      };
    };
    const bands = [bandOf("p10_ms", "p90_ms", "10-90%", 0.06), bandOf("p25_ms", "p75_ms", "25-75%", 0.12)];
    const traces: PlotParams["data"] = [
      ...bands.map((b) => b.legend),
      ...distributionTraces({
        steps: variant.steps,
        distributions: dists,
        topMs,
        y,
        shape: drawnShape,
        anchor,
        fmt,
        overlay: overlay?.elapsed_ms,
        resolutionMs: variant.time_resolution_ms,
        activities: variant.activities,
        stepColors: hexes.map((hex) => hexTriple(hex).join(", ")),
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
      {
        type: "scatter",
        mode: "lines",
        x,
        y: pick("mean_ms"),
        name: "Mean",
        line: { color: COLOR_VARIANT, width: 2, dash: "dash" },
        hoverinfo: "skip",
      },
      ...(overlay
        ? [
            {
              type: "scatter" as const,
              mode: "lines+markers" as const,
              x,
              y: overlay.elapsed_ms.map((ms) => y(Math.min(ms, topMs))),
              name: `Case ${overlay.case_id}`,
              legendgroup: "case",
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
    return { traces, bands: bands.map((b) => b.shape), activities: variant.activities, x, topMs, unit };
  }, [profile, overlay, drawnShape, anchor, fmt, activityColor]);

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
    const { activities: steps, x, topMs, unit, bands } = drawn;
    const chevrons = chevronAxis(steps, chips, plotWidth / steps.length);
    const layout: PlotParams["layout"] = {
      autosize: true,
      margin: { t: 32, b: 96, l: 64, r: 16 },
      // Closest, so each bin of a distribution can carry its own hover.
      hovermode: "closest",
      // Left-aligned also where the label flips left of its point (the last step): the hovers'
      // lines are indented and headed, and read like a list.
      hoverlabel: { align: "left" },
      legend: {
        orientation: "h",
        y: 1.02,
        yanchor: "bottom",
        x: 0,
        font: { size: 11 },
        title: { text: "Click to show or hide:", font: { size: 11, color: "gray" } },
      },
      // The steps are labeled by the variant's chevrons below the plot, not by tick labels.
      shapes: [
        ...bands.filter((b) => !hidden.includes(b.name)),
        ...chevrons.shapes,
      ] as PlotParams["layout"]["shapes"],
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
    // A hidden legend entry stays greyed out; the other traces of its group are removed.
    const traces = drawn.traces.map((t) => {
      const key = legendKey(t);
      if (!key || !hidden.includes(key)) return t;
      return { ...t, visible: (t as Legend).showlegend === false ? false : ("legendonly" as const) };
    });
    return { traces, layout };
  }, [drawn, chips, plotWidth, hidden]);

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
          display: "grid",
          gridTemplateColumns: "auto minmax(0, 1fr)",
          alignItems: "start",
          gap: "4px 8px",
          padding: "4px 8px",
        }}
      >
        <RowLabel
          title={
            meta
              ? `${meta.num_variants.toLocaleString("en")} variants, ${meta.num_timed_cases.toLocaleString("en")} cases` +
                (meta.num_untimed_cases > 0
                  ? `, ${meta.num_untimed_cases.toLocaleString("en")} without timestamps left out`
                  : "")
              : undefined
          }
        >
          Variant
        </RowLabel>
        <VariantPicker
          list={variants}
          selected={selected}
          onSelect={(v) => selectVariant(v.activities)}
          disabled={fixed("variant")}
          sort={variantSort}
          onSortChange={setVariantSort}
          sortDisabled={fixed("variantSort")}
          totalCases={meta?.num_timed_cases ?? 0}
          numVariants={meta?.num_variants ?? 0}
          untimedCases={meta?.num_untimed_cases ?? 0}
          fmt={fmt}
          onStep={stepVariant}
          canStep={{
            prev: sortPosition !== undefined && sortPosition > 0,
            next: sortPosition !== undefined && !!meta && sortPosition + 1 < meta.num_variants,
          }}
        />
        <RowLabel>Case</RowLabel>
        <div
          style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 12px", minWidth: 0 }}
        >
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
            disabled={fixed("case")}
            sort={caseSort}
            onSortChange={setCaseSort}
            sortDisabled={fixed("caseSort")}
            fmt={fmt}
            onStep={stepCase}
            canStep={{
              prev: caseIndex > 0,
              next: !!profile && caseIndex + 1 < profile.num_cases,
            }}
          />
          {hasDistributions && (
            <div
              style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}
            >
              <Option
                label="Transitions start at"
                help="Transition times are drawn right of each step. Starting at 0, they read off the y-axis as durations. Starting at the step's median time since case start, they show when the next step is reached."
              >
                {fixed("gapAnchor") ? (
                  <Text size="1" weight="medium">
                    {anchor === "zero" ? "0" : "Step median"}
                  </Text>
                ) : (
                  <SegmentedControl.Root size="1" value={anchor} onValueChange={(v) => setAnchor(v)}>
                    <SegmentedControl.Item value="zero">0</SegmentedControl.Item>
                    <SegmentedControl.Item value="predecessor">Step median</SegmentedControl.Item>
                  </SegmentedControl.Root>
                )}
              </Option>
              <Separator orientation="vertical" />
              <Option
                label="Draw as"
                help="Shape of the distributions at each step. Bars and Strip show histograms, Curve a kernel density estimate, and Cases every case at its time unit (e.g., one day) without bins."
              >
                {/* A stored "cases" shows as bars on hosts without unit counts. */}
                {fixed("distShape") ? (
                  <Text size="1" weight="medium">
                    {SHAPE_LABEL[drawnShape]}
                  </Text>
                ) : (
                  <SegmentedControl.Root size="1" value={drawnShape} onValueChange={(v) => setShape(v)}>
                    <SegmentedControl.Item value="bars">Bars</SegmentedControl.Item>
                    <SegmentedControl.Item value="curve">Curve</SegmentedControl.Item>
                    <SegmentedControl.Item value="strip">Strip</SegmentedControl.Item>
                    {(!profile || hasUnits) && (
                      <SegmentedControl.Item value="cases">Cases</SegmentedControl.Item>
                    )}
                  </SegmentedControl.Root>
                )}
              </Option>
            </div>
          )}
        </div>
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
            onLegendClick={(e) => {
              const key = legendKey(e.data[e.curveNumber]);
              if (key) setHidden(hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]);
              return false;
            }}
            onLegendDoubleClick={() => false}
          />
        ) : (
          <LoadingState label="computing variant timing" slowAfterMs={8000} />
        )}
      </div>
    </div>
  );
}
