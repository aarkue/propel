import { useMemo } from "react";
import type { ControlsProps } from "../viewer/loadable";
import { isFixedControl, useControls } from "../viewer/view-state";
import type { PlotParams } from "react-plotly.js";
import { ThemedPlot as Plot, usePlotColors } from "./themed-plot";
import { fmtInt, Metric, MetricRow, type Option, OptionMenu, Toolbar } from "../kit";
import { useViewerConfig, type ViewerProps } from "../viewer/viewer-config";

// Local view-model mirroring the generated @r4pm/client type.
export interface AggregatedEventTimestamps {
  /** Events per activity, by period start (ms, as a string key). */
  events_per_timestamp: Record<string, Record<string, number>>;
  /** The activities to stack. Default: every activity of `events_per_timestamp`. */
  activities?: string[];
}

function sum(values: (number | undefined)[]): number {
  return values.reduce<number>((s, a) => s + (a ?? 0), 0);
}

type Mode = "per-activity" | "aggregated";
const MODES: Option<Mode>[] = [
  { value: "per-activity", label: "Per activity", description: "Stacked bars, one color per activity" },
  { value: "aggregated", label: "All events", description: "One bar per period" },
];
const COLORS = { bar: "--accent-9" } as const;

/** The bar mode of the events per time chart. Also its view-state keys. */
export interface EventsPerTimeControls {
  /** Stacked per activity, or one bar per period. Default "per-activity". */
  mode: "per-activity" | "aggregated";
}

export const DEFAULT_EVENTS_PER_TIME_CONTROLS: EventsPerTimeControls = { mode: "per-activity" };

/** Props of {@link EventsPerTimeChart}. View-state key: `mode`. One `ViewStateProvider` serves one
 *  view. */
export interface EventsPerTimeChartProps
  extends ViewerProps<AggregatedEventTimestamps>,
    ControlsProps<EventsPerTimeControls> {}

/** Histogram of events over time, aggregated or stacked per activity.
 *  Honors: colorOf. */
export function EventsPerTimeChart(props: EventsPerTimeChartProps) {
  const { data } = props;
  const { colorOf } = useViewerConfig(props);
  const [controls, set] = useControls(DEFAULT_EVENTS_PER_TIME_CONTROLS, props);
  const { mode } = controls;
  const fixed = isFixedControl(props.controls, props.onControlsChange, "mode");
  const setMode = (mode: Mode) => set({ mode });
  const colors = usePlotColors(COLORS);

  const sortedTimestamps = useMemo(() => {
    const ts = Object.keys(data.events_per_timestamp).map((t) => parseInt(t, 10));
    ts.sort((a, b) => a - b);
    return ts;
  }, [data]);

  const sortedActs = useMemo(() => {
    const acts = data.activities
      ? [...data.activities]
      : [...new Set(Object.values(data.events_per_timestamp).flatMap((c) => Object.keys(c)))];
    acts.sort((a, b) => b.localeCompare(a));
    return acts;
  }, [data]);

  const totals = useMemo(
    () => sortedTimestamps.map((t) => sum(Object.values(data.events_per_timestamp[t] ?? {}))),
    [data, sortedTimestamps],
  );
  const peak = totals.length ? totals.indexOf(totals.reduce((m, v) => Math.max(m, v))) : -1;

  const plotData: PlotParams["data"] =
    mode === "aggregated"
      ? [
          {
            x: sortedTimestamps,
            y: totals,
            type: "bar",
            marker: { color: colors.bar },
            hovertemplate: "%{y:,} events<extra></extra>",
          },
        ]
      : sortedActs.map((act) => ({
          x: sortedTimestamps,
          y: sortedTimestamps.map((t) => data.events_per_timestamp[t]?.[act] ?? 0),
          type: "bar",
          name: act,
          hovertemplate: `${act}: %{y:,}<extra></extra>`,
          marker: { color: colorOf?.("activity", act) ?? "#888888" },
        }));

  return (
    <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", minHeight: 200 }}>
      <div data-export-ignore>
        <Toolbar>
          <OptionMenu label="Show" value={mode} options={MODES} onChange={setMode} readOnly={fixed} />
        </Toolbar>
      </div>
      <div style={{ padding: "14px 16px 0" }}>
        <MetricRow>
          <Metric label="Events" value={fmtInt(totals.reduce((a, b) => a + b, 0))} />
          {peak >= 0 && (
            <Metric
              label="Period with most events"
              value={new Date(sortedTimestamps[peak]).toLocaleDateString()}
              hint={`${fmtInt(totals[peak])} events`}
            />
          )}
          {sortedTimestamps.length > 0 && (
            <Metric
              label="From"
              value={new Date(sortedTimestamps[0]).toLocaleDateString()}
              hint={`to ${new Date(sortedTimestamps[sortedTimestamps.length - 1]).toLocaleDateString()}`}
            />
          )}
        </MetricRow>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <Plot
          data={plotData}
          layout={{
            autosize: true,
            showlegend: mode === "per-activity",
            legend: {
              font: { size: 11 },
              bgcolor: "rgba(0,0,0,0)",
              itemsizing: "constant",
              orientation: "h",
              y: 1.0,
              yref: "paper",
              yanchor: "bottom",
            },
            hovermode: "x unified",
            hoverdistance: -1,
            barmode: "stack",
            margin: { t: 8, b: 40, l: 60, r: 20 },
            xaxis: { fixedrange: false, type: "date" },
            bargap: 0.08,
            yaxis: { range: [0, null], fixedrange: true, title: "Events" },
          }}
          config={{ displaylogo: false, displayModeBar: false }}
          style={{ width: "100%", height: "100%" }}
          useResizeHandler
        />
      </div>
    </div>
  );
}
