import { IconButton, Slider, Tooltip } from "@r4pm/components/ui";
import { FaArrowDown, FaArrowRight } from "react-icons/fa";
import { PiChartBar, PiMinus, PiPlus, PiTimer } from "react-icons/pi";
import { SlGraph } from "react-icons/sl";
import { type Option, Segmented } from "../kit";
import type { LayoutDirection } from "../viewer/viewer-config";
import type { DfgFixedControls } from "./controls";
import { type DfgCoverage, type DfgMetric, isPerformanceMetric } from "./util/dfg-model";

export interface DfgSettingsProps {
  metric: DfgMetric;
  onMetricChange: (m: DfgMetric) => void;
  edgeSlider: number;
  onEdgeSliderChange: (v: number) => void;
  coverage: DfgCoverage;
  /** The metrics to offer; a performance metric only if some arc has a value for it. */
  metrics: DfgMetric[];
  /** Show the edge slider and the coverage. False for a DFG without counts. */
  showArcFilter?: boolean;
  /** Tooltip of the edge slider: what it keeps. */
  arcFilterHint?: string;
  /** Layout flow direction: "TB" (top-to-bottom) or "LR" (left-to-right). */
  direction: LayoutDirection;
  onDirectionChange: (d: LayoutDirection) => void;
  /** Hide the frequency/performance metric picker, for a view that labels arcs itself. */
  hideMetrics?: boolean;
  /** Widgets shown disabled with their value, for fields the host fixes. */
  fixed?: DfgFixedControls;
}

const FREQ_METRICS: Option<DfgMetric>[] = [
  { value: "count", label: "#", description: "Count: how often the arc was taken" },
  { value: "pct_source", label: "%", description: "Share of the source activity's occurrences" },
];

const PERF_METRICS: Option<DfgMetric>[] = [
  { value: "mean", label: "Avg", description: "Mean time between the two activities" },
  { value: "median", label: "Med", description: "Median time between the two activities" },
  { value: "p90", label: "P90", description: "90th percentile of the time between the two activities" },
  { value: "min", label: "Min", description: "Shortest passage" },
  { value: "max", label: "Max", description: "Longest passage" },
];

const DIRECTIONS: Option<LayoutDirection>[] = [
  { value: "TB", label: "Top-down layout", icon: <FaArrowDown /> },
  { value: "LR", label: "Left-to-right layout", icon: <FaArrowRight /> },
];

const MODES: Option<"freq" | "perf">[] = [
  { value: "freq", label: "Label arcs by frequency", icon: <PiChartBar size={14} /> },
  { value: "perf", label: "Label arcs by time", icon: <PiTimer size={14} /> },
];

export default function DfgSettings({
  metric,
  onMetricChange,
  edgeSlider,
  onEdgeSliderChange,
  coverage,
  metrics,
  showArcFilter = true,
  arcFilterHint = "Arcs shown, most frequent first",
  direction,
  onDirectionChange,
  hideMetrics,
  fixed = {},
}: DfgSettingsProps) {
  // The slider moves over the values at which the graph changes, so every step shows a difference.
  const { steps } = coverage.edges;
  const last = Math.max(steps.length - 1, 0);
  let at = 0;
  while (at < last && steps[at + 1] <= edgeSlider) at++;
  const go = (i: number) => onEdgeSliderChange(steps[Math.min(Math.max(i, 0), last)] ?? 0);
  const isPerf = isPerformanceMetric(metric);
  const freq = FREQ_METRICS.filter((o) => metrics.includes(o.value));
  const perf = PERF_METRICS.filter((o) => metrics.includes(o.value));
  return (
    <div
      style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "4px 2px" }}
    >
      <Segmented
        value={direction}
        options={DIRECTIONS}
        onChange={onDirectionChange}
        disabled={fixed.direction}
        compact
        iconOnly
        tooltipSide="left"
        aria-label="Layout direction"
      />
      {showArcFilter && (
        <>
          <Divider />
          <Tooltip content={arcFilterHint} side="left">
            <span style={{ color: "var(--gray-10)", display: "flex" }}>
              <SlGraph size={15} aria-label="Arcs" />
            </span>
          </Tooltip>
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            aria-label="More arcs"
            disabled={fixed.edgeSlider}
            onClick={() => go(at + 1)}
          >
            <PiPlus />
          </IconButton>
          <Slider
            size="2"
            orientation="vertical"
            min={0}
            max={Math.max(last, 1)}
            step={1}
            value={[at]}
            onValueChange={(v) => go(v[0])}
            disabled={fixed.edgeSlider}
            style={{ height: 112 }}
          />
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            aria-label="Fewer arcs"
            disabled={fixed.edgeSlider}
            onClick={() => go(at - 1)}
          >
            <PiMinus />
          </IconButton>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              lineHeight: 1.25,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--gray-12)" }}>
              {coverage.edges.shown} / {coverage.edges.total}
            </span>
            <span style={{ fontSize: 10, color: "var(--gray-10)" }}>{coverage.edges.pct}% of flow</span>
            <span style={{ fontSize: 10, color: "var(--gray-9)" }}>
              {coverage.activities.shown} / {coverage.activities.total} activities
            </span>
          </div>
        </>
      )}
      {!hideMetrics && metrics.length > 0 && (
        <>
          <Divider />
          {freq.length > 0 && perf.length > 0 && (
            <Segmented
              value={isPerf ? "perf" : "freq"}
              options={MODES}
              onChange={(m) => {
                if (m === "perf" && !isPerf) onMetricChange(perf[0].value);
                if (m === "freq" && isPerf) onMetricChange(freq[0].value);
              }}
              disabled={fixed.metric}
              compact
              iconOnly
              tooltipSide="left"
              aria-label="Arc labels"
            />
          )}
          <Segmented
            value={metric}
            options={isPerf ? perf : freq}
            onChange={onMetricChange}
            disabled={fixed.metric}
            compact
            wrap
            tooltipSide="left"
            aria-label="Arc metric"
          />
        </>
      )}
    </div>
  );
}

function Divider() {
  return <div style={{ alignSelf: "stretch", height: 1, margin: "0 6px", background: "var(--gray-a4)" }} />;
}
