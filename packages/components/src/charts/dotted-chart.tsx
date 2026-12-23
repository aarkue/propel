import { Button, IconButton, Popover, Select, Slider, Switch, Text, TextField } from "@r4pm/components/ui";
import { type JSX, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type Option, OptionMenu, Segmented, Toolbar } from "../kit";
import { type ControlsProps, useLoad, type ViewLoader } from "../viewer/loadable";
import { isFixedControl, useControls } from "../viewer/view-state";
import { PiChartLineDown, PiChartLineUp, PiSlidersHorizontal, PiX } from "react-icons/pi";
import { ThemedPlot as Plot } from "./themed-plot";
import { ErrorState } from "../feedback/ErrorState";
import { IndeterminateBar } from "../feedback/IndeterminateBar";
import { LoadingState } from "../feedback/LoadingState";
import { colorForSeed, useViewerConfig } from "../viewer/viewer-config";
import { pickTimeUnit } from "./variant-time-profile-data";
import {
  autoDotSize,
  countVisibleDots,
  type DottedChartCaseOrder,
  orderRows,
  parsePlotlyDate,
  rowPositions,
} from "./dotted-chart-rows";

// Local view-models mirroring the generated `@r4pm/client` bindings.
export interface DottedChartPoints {
  x: number[];
  y: number[];
}

export interface DottedChartData {
  dots_per_color: Record<string, DottedChartPoints>;
  y_values: string[];
}

export interface DottedChartOptions {
  x_axis: "Time" | "TimeSinceCaseStart" | "TimeRelativeToCaseDuration" | "StepNumberSinceCaseStart";
  y_axis: "Case" | "Resource" | { EventAttribute: string } | { CaseAttribute: string };
  color_axis: "Activity" | "Resource" | "Case" | { EventAttribute: string } | { CaseAttribute: string };
  timestamp_key: string;
}

// Axis option types are inlined in the generated `DottedChartOptions`; alias them so controls stay typed.
type DottedChartXAxis = DottedChartOptions["x_axis"];
type DottedChartYAxis = DottedChartOptions["y_axis"];
type DottedChartColorAxis = DottedChartOptions["color_axis"];

/** The three axis selections that drive what the backend computes. Lifted to the
 *  host (which owns the fetch) so changing an axis can trigger a refetch. */
export interface DottedChartAxisConfig {
  x: DottedChartXAxis;
  y: DottedChartYAxis;
  color: DottedChartColorAxis;
}

/** The settings of the dotted chart: the three axes (engine parameters, the host computes the dots
 *  for them) and how the chart draws them. Also its view-state keys. */
export interface DottedChartControls extends DottedChartAxisConfig {
  /** Row order. "end" and "span" need a time x axis and fall back to "start". Default "start". */
  caseOrder: DottedChartCaseOrder;
  /** "up": the first rows in `caseOrder` at the bottom. Default "up". */
  direction: "up" | "down";
  /** Show the row labels. Default true. */
  rowLabels: boolean;
  /** Size the dots by how many are visible. Default true. */
  autoDotSize: boolean;
  /** Factor on the automatic dot size. Default 1. */
  autoDotScale: number;
  /** Dot diameter in px without `autoDotSize`. Default 3. */
  markerSize: number;
  /** Dot opacity in percent. Default 65. */
  markerOpacity: number;
  /** Hover tooltips on dots. Default false. */
  hoverEnabled: boolean;
}

export const DEFAULT_DOTTED_CHART_CONTROLS: DottedChartControls = {
  x: "Time",
  y: "Case",
  color: "Activity",
  caseOrder: "start",
  direction: "up",
  rowLabels: true,
  autoDotSize: true,
  autoDotScale: 1,
  markerSize: 3,
  markerOpacity: 65,
  hoverEnabled: false,
};

const ENGINE: readonly (keyof DottedChartControls)[] = ["x", "y", "color"];
const TIMESTAMP_KEY = "time:timestamp";

const X_AXES: Option<DottedChartXAxis>[] = [
  { value: "Time", label: "Time", description: "Calendar time of each event" },
  {
    value: "TimeSinceCaseStart",
    label: "Since case start",
    description: "Aligns cases at their first event",
  },
  {
    value: "TimeRelativeToCaseDuration",
    label: "Share of case",
    description: "0% at the first event, 100% at the last",
  },
  {
    value: "StepNumberSinceCaseStart",
    label: "Step number",
    description: "Position of the event in its case",
  },
];

function xAxisTitle(x: DottedChartXAxis, unitLabel: string): string {
  switch (x) {
    case "Time":
      return "Time";
    case "TimeSinceCaseStart":
      return `Time since case start (${unitLabel})`;
    case "StepNumberSinceCaseStart":
      return "Step since case start";
    default:
      return "Share of case duration";
  }
}

function xHoverText(x: DottedChartXAxis, unitLabel: string): string {
  switch (x) {
    case "Time":
      return "%{x|%Y-%m-%d %H:%M:%S}";
    case "TimeSinceCaseStart":
      return `%{x:.2f} ${unitLabel} after case start`;
    case "StepNumberSinceCaseStart":
      return "step %{x}";
    default:
      return "%{x:.1%} of the case duration";
  }
}

const DATE_TICK_STOPS: Partial<Plotly.TickFormatStop>[] = [
  { dtickrange: [null, 1000], value: "%H:%M:%S.%L<br>%Y-%m-%d" },
  { dtickrange: [1000, 60_000], value: "%H:%M:%S<br>%Y-%m-%d" },
  { dtickrange: [60_000, 86_400_000], value: "%H:%M<br>%Y-%m-%d" },
  { dtickrange: [86_400_000, "M1"], value: "%Y-%m-%d" },
  { dtickrange: ["M1", "M12"], value: "%b %Y" },
  { dtickrange: ["M12", null], value: "%Y" },
];

/** Label of each row order, and what sits at the bottom in ascending direction. */
function caseOrderText(
  order: DottedChartCaseOrder,
  byCase: boolean,
): { label: string; low: string; high: string } {
  switch (order) {
    case "start":
      return byCase
        ? { label: "Case start", low: "Earliest start", high: "latest" }
        : { label: "First appearance", low: "First to appear", high: "last" };
    case "end":
      return byCase
        ? { label: "Case end", low: "Earliest end", high: "latest" }
        : { label: "Last appearance", low: "Earliest last appearance", high: "latest" };
    case "span":
      return byCase
        ? { label: "Case duration", low: "Shortest case", high: "longest" }
        : { label: "Active span", low: "Shortest span", high: "longest" };
    default:
      return { label: "Number of events", low: "Fewest events", high: "most" };
  }
}

const DIRECTIONS: Option<"up" | "down">[] = [
  { value: "up", label: "Ascending", icon: <PiChartLineUp /> },
  { value: "down", label: "Descending", icon: <PiChartLineDown /> },
];

const DOT_SIZES: Option<"auto" | "fixed">[] = [
  { value: "auto", label: "By zoom" },
  { value: "fixed", label: "Fixed" },
];

const ORDERS_TIMED: DottedChartCaseOrder[] = ["start", "end", "span", "events"];
// End and duration need a time x axis.
const ORDERS_UNTIMED: DottedChartCaseOrder[] = ["start", "events"];

function yAxisTitle(y: DottedChartYAxis): string {
  if (y === "Case") return "Case";
  if (y === "Resource") return "Resource";
  if ("CaseAttribute" in y) return `${y.CaseAttribute} (case)`;
  return `${y.EventAttribute} (event)`;
}

function colorAxisTitle(c: DottedChartColorAxis): string {
  if (c === "Activity") return "Activity";
  if (c === "Resource") return "Resource";
  if (c === "Case") return "Case";
  if ("CaseAttribute" in c) return `${c.CaseAttribute} (case)`;
  return `${c.EventAttribute} (event)`;
}

interface DottedChartBaseProps extends ControlsProps<DottedChartControls> {
  /** Optional bridge for downstream filtering (time-range selection). */
  onSelect?: (s: { scope: string; key: string }) => void;
  /** @deprecated The host panel shows the title. */
  title?: string;
}

/** Props of {@link DottedChart}: the dots from the host (`data`, with its own `loading`, `error`
 *  and `onRetry`) or fetched by the chart (`load`). The axes are engine parameters: interactive
 *  with `onControlsChange` or `load` unless pinned in `controls` without `onControlsChange`, else
 *  plain text. The other {@link DottedChartControls} are interactive without a handler; one pinned
 *  without `onControlsChange` shows as a disabled widget. View-state keys: the fields of `DottedChartControls`. One
 *  `ViewStateProvider` serves one view. */
export type DottedChartProps = DottedChartBaseProps &
  (
    | {
        /** Computed dots (`dots_per_color` + `y_values`). Undefined while loading. */
        data?: DottedChartData;
        loading?: boolean;
        error?: unknown;
        onRetry?: () => void;
        load?: never;
      }
    | {
        data?: never;
        loading?: never;
        error?: never;
        onRetry?: never;
        /** Fetch the dots for the axes (see `ViewLoader`). */
        load: ViewLoader<DottedChartData, DottedChartControls>;
      }
  );

/** Configurable dotted chart; backend-free: the host computes the dots for the axes (`data`) or
 *  the chart fetches them (`load`). */
export function DottedChart(props: DottedChartProps): JSX.Element {
  const { controls: controlled, onControlsChange, defaultControls, onSelect } = props;
  const [controls, setControls] = useControls(DEFAULT_DOTTED_CHART_CONTROLS, {
    controls: controlled,
    onControlsChange,
    defaultControls,
  });
  const loaded = useLoad(props.data, props.load, controls, ENGINE);
  const data = loaded.data;
  const loading = props.load ? loaded.loading && !data : props.loading;
  const error = props.load ? loaded.error : props.error;
  const onRetry = props.load ? loaded.retry : props.onRetry;
  const editable = onControlsChange !== undefined || props.load !== undefined;
  const fixed = (k: keyof DottedChartControls) => isFixedControl(controlled, onControlsChange, k);
  const axisFixed = (k: "x" | "y" | "color") => !editable || fixed(k);
  const { colorOf } = useViewerConfig({});
  const plotID = useRef(Math.random().toString());
  const {
    markerSize,
    markerOpacity,
    hoverEnabled,
    direction,
    caseOrder: storedOrder,
    rowLabels: showRowLabels,
    autoDotSize: autoSize,
    autoDotScale: autoScale,
  } = controls;
  const setMarkerSize = (markerSize: number) => setControls({ markerSize });
  const setMarkerOpacity = (markerOpacity: number) => setControls({ markerOpacity });
  const setHoverEnabled = (hoverEnabled: boolean) => setControls({ hoverEnabled });
  const setDirection = (direction: "up" | "down") => setControls({ direction });
  const setCaseOrder = (caseOrder: DottedChartCaseOrder) => setControls({ caseOrder });
  const setShowRowLabels = (rowLabels: boolean) => setControls({ rowLabels });
  const setAutoSize = (autoDotSize: boolean) => setControls({ autoDotSize });
  const setAutoScale = (autoDotScale: number) => setControls({ autoDotScale });
  // Drive the auto dot size.
  const [zoom, setZoom] = useState<{ x: [number, number] | null; y: [number, number] | null }>({
    x: null,
    y: null,
  });
  const [plotSize, setPlotSize] = useState({ width: 900, height: 400 });
  const [plotBox, setPlotBox] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!plotBox) return;
    const ro = new ResizeObserver(
      ([e]) => e && setPlotSize({ width: e.contentRect.width, height: e.contentRect.height }),
    );
    ro.observe(plotBox);
    return () => ro.disconnect();
  }, [plotBox]);
  // Bumped by "Reset zoom". Otherwise `uirevision` keeps Plotly's zoom across re-renders.
  const [zoomReset, setZoomReset] = useState(0);

  const { x: xAxisConfig, y: yAxisConfig, color: colorAxisConfig } = controls;
  const timedX = xAxisConfig === "Time" || xAxisConfig === "TimeSinceCaseStart";
  const orderOptions = timedX ? ORDERS_TIMED : ORDERS_UNTIMED;
  const caseOrder: DottedChartCaseOrder = orderOptions.includes(storedOrder as DottedChartCaseOrder)
    ? (storedOrder as DottedChartCaseOrder)
    : "start";
  const orderText = caseOrderText(caseOrder, yAxisConfig === "Case");
  // biome-ignore lint/correctness/useExhaustiveDependencies: new data or axes start unzoomed
  useEffect(() => setZoom({ x: null, y: null }), [data, xAxisConfig, yAxisConfig, colorAxisConfig]);
  // Reordered rows put other cases under a kept y range, so a new order starts with the full y axis.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the row order changes
  useEffect(() => setZoom((z) => ({ ...z, y: null })), [caseOrder, direction]);
  // New data resets Plotly's zoom too, via `uirevision`.
  const dataRev = useRef({ data, rev: 0 });
  if (dataRev.current.data !== data) dataRev.current = { data, rev: dataRev.current.rev + 1 };
  const setAxis = (patch: Partial<DottedChartAxisConfig>) => setControls(patch);

  const durationUnit = useMemo(() => {
    let max = 0;
    for (const { x } of Object.values(data?.dots_per_color ?? {})) for (const v of x) if (v > max) max = v;
    return pickTimeUnit(max);
  }, [data]);
  const isDuration = xAxisConfig === "TimeSinceCaseStart";

  // Direction is set through the category order. A "min reversed" autorange flips back to ascending
  // once Plotly writes a `range` into the layout object and reads it again.
  const yCategories = useMemo(() => {
    const ys = data ? orderRows(data, caseOrder) : [];
    return direction === "up" ? ys : [...ys].reverse();
  }, [data, caseOrder, direction]);

  const rowPos = useMemo(
    () => (data ? rowPositions(data, yCategories) : new Int32Array()),
    [data, yCategories],
  );
  const visibleDots = useMemo(
    () => (data ? countVisibleDots(data, rowPos, isDuration ? 1 / durationUnit.ms : 1, zoom.x, zoom.y) : 0),
    [data, rowPos, isDuration, durationUnit, zoom],
  );
  // Box minus room for legend, labels and titles.
  const plotArea = Math.max(1, plotSize.width - 140) * Math.max(1, plotSize.height - 170);
  const dotSize = autoSize ? autoDotSize(plotArea, visibleDots, autoScale) : markerSize;

  const [plotData, usingGl]: [Plotly.Data[], boolean] | [undefined, undefined] = useMemo(() => {
    if (data) {
      const useScatterGL = true;
      return [
        // The engine's map has no stable order; frequent values first, so rare dots draw on top.
        Object.keys(data.dots_per_color)
          .sort(
            (a, b) =>
              (data.dots_per_color[b]?.x.length ?? 0) - (data.dots_per_color[a]?.x.length ?? 0) ||
              a.localeCompare(b),
          )
          .map(
            (act) =>
              ({
                mode: "markers",
                type: useScatterGL ? "scattergl" : "scatter",
                name: act.length > 50 ? `${act.substring(0, 50 - 3)}...` : act,
                x: isDuration
                  ? data.dots_per_color[act]?.x.map((v) => v / durationUnit.ms)
                  : data.dots_per_color[act]?.x,
                y: data.dots_per_color[act]?.y.map((i) => data.y_values[i]),
                hovertemplate: `%{y}<br>${xHoverText(xAxisConfig, durationUnit.label)}<extra>%{fullData.name}</extra>`,
                marker: {
                  size: dotSize,
                  opacity: markerOpacity / 100,
                  // Shared activity colors only apply when coloring BY activity; other axes keep the local palette.
                  color:
                    (colorAxisConfig === "Activity" ? colorOf?.("activity", act) : undefined) ??
                    colorForSeed(act),
                },
              }) satisfies Plotly.Data,
          ),
        useScatterGL,
      ];
    }
    return [undefined, undefined];
  }, [data, markerOpacity, dotSize, colorAxisConfig, colorOf, isDuration, durationUnit, xAxisConfig]);

  const zoomKey = `${JSON.stringify([xAxisConfig, yAxisConfig, colorAxisConfig])}|${zoomReset}|${dataRev.current.rev}`;
  const layout: Partial<Plotly.Layout> = useMemo(() => {
    return {
      font: { size: 12 },
      autosize: true,
      uirevision: zoomKey,
      legend: {
        font: { size: 11 },
        bgcolor: "#ffffff00",
        title: { text: colorAxisTitle(colorAxisConfig) },
        itemsizing: "constant",
        orientation: "h",
        y: 1.0,
        yref: "paper",
        yanchor: "bottom",
      },
      hovermode: hoverEnabled ? "closest" : false,
      xaxis: {
        fixedrange: false,
        range: xAxisConfig === "TimeRelativeToCaseDuration" ? [0, 1] : undefined,
        type: xAxisConfig === "Time" ? "date" : "linear",
        title: { text: xAxisTitle(xAxisConfig, durationUnit.label), font: { size: 13 } },
        tickfont: { size: 11 },
        automargin: true,
        zeroline: false,
        ...(xAxisConfig === "Time" ? { tickformatstops: DATE_TICK_STOPS, nticks: 10 } : {}),
        ...(xAxisConfig === "TimeRelativeToCaseDuration" ? { tickformat: ".0%" } : {}),
        ...(xAxisConfig === "StepNumberSinceCaseStart" ? { tickformat: "d" } : {}),
        ...(isDuration ? { tickformat: ",~r" } : {}),
      },
      yaxis: {
        // Per-axis keys replace the layout's, so the y key must carry it too.
        uirevision: `${zoomKey}|${caseOrder}|${direction}`,
        fixedrange: false,
        type: "category",
        tickfont: { size: 9 },
        showticklabels: showRowLabels,
        categoryorder: "array",
        categoryarray: yCategories,
        title: {
          text: `${yAxisTitle(yAxisConfig)} (${(data?.y_values.length ?? 0).toLocaleString("en")})`,
          font: { size: 13 },
        },
        automargin: true,
        autorange: "min",
        minallowed: 0,
        zeroline: false,
      },
    };
  }, [
    xAxisConfig,
    yAxisConfig,
    colorAxisConfig,
    yCategories,
    hoverEnabled,
    showRowLabels,
    durationUnit,
    isDuration,
    zoomKey,
    caseOrder,
    direction,
    data?.y_values.length,
  ]);

  const config: Partial<Plotly.Config> = useMemo(
    () => ({ displaylogo: false, displayModeBar: false, responsive: false, autosizable: true }),
    [],
  );

  const handleRelayout = (ev: Readonly<Plotly.PlotRelayoutEvent>) => {
    const r = ev as unknown as Record<string, unknown>;
    const range = (axis: "xaxis" | "yaxis"): [number, number] | null | undefined => {
      if (`${axis}.autorange` in r) return null;
      const parse =
        axis === "xaxis" && xAxisConfig === "Time"
          ? parsePlotlyDate
          : (v: unknown) => (typeof v === "number" ? v : null);
      const a = parse(r[`${axis}.range[0]`]);
      const b = parse(r[`${axis}.range[1]`]);
      return a != null && b != null ? [Math.min(a, b), Math.max(a, b)] : undefined;
    };
    const xr = range("xaxis");
    const yr = range("yaxis");
    if (xr !== undefined || yr !== undefined) {
      setZoom((z) => ({ x: xr === undefined ? z.x : xr, y: yr === undefined ? z.y : yr }));
    }
    if (xAxisConfig === "Time" && xr) onSelect?.({ scope: "time-range", key: `${xr[0]}/${xr[1]}` });
  };

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        paddingBottom: "0.5rem",
      }}
    >
      {props.load && loaded.loading && data && <IndeterminateBar />}
      <div data-export-ignore>
        <Toolbar
          end={
            usingGl && (
              <Text
                size="1"
                color="gray"
                title="Many dots, so the chart draws with WebGL. An SVG export is partly rasterized."
              >
                WebGL rendering
              </Text>
            )
          }
        >
          <OptionMenu
            label="X axis"
            value={xAxisConfig}
            options={X_AXES}
            onChange={(v) => setAxis({ x: v })}
            readOnly={axisFixed("x")}
          />
          <Popover.Root>
            <Popover.Trigger>
              <button type="button" className="r4pm-option-trigger">
                <PiSlidersHorizontal style={{ color: "var(--gray-10)" }} />
                <span style={{ color: "var(--gray-12)", fontWeight: 500 }}>Options</span>
              </button>
            </Popover.Trigger>
            <Popover.Content width="340px" style={{ padding: 0 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 12px",
                  borderBottom: "1px solid var(--gray-a4)",
                }}
              >
                <Text size="2" weight="bold">
                  Chart options
                </Text>
                <Popover.Close>
                  <IconButton title="Close" size="1" variant="ghost" color="gray">
                    <PiX />
                  </IconButton>
                </Popover.Close>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 14, padding: 12 }}>
                <OptionSection title="Axes">
                  {!axisFixed("x") && (
                    <OptionRow label="X axis">
                      <Select.Root
                        size="1"
                        value={xAxisConfig}
                        onValueChange={(v) => setAxis({ x: v as DottedChartXAxis })}
                      >
                        <Select.Trigger variant="surface" style={{ width: "100%" }} />
                        <Select.Content>
                          <Select.Item value="Time">Time</Select.Item>
                          <Select.Item value="TimeSinceCaseStart">Time since case start</Select.Item>
                          <Select.Item value="TimeRelativeToCaseDuration">Share of case duration</Select.Item>
                          <Select.Item value="StepNumberSinceCaseStart">Step since case start</Select.Item>
                        </Select.Content>
                      </Select.Root>
                    </OptionRow>
                  )}
                  <OptionRow label="Y axis">
                    {axisFixed("y") ? (
                      <Text size="2">{yAxisTitle(yAxisConfig)}</Text>
                    ) : (
                      <AxisChoice
                        value={yAxisConfig}
                        fixed={["Case", "Resource"]}
                        defaultAttribute="concept:name"
                        onChange={(y) => setAxis({ y: y as DottedChartYAxis })}
                      />
                    )}
                  </OptionRow>
                  <OptionRow label="Color">
                    {axisFixed("color") ? (
                      <Text size="2">{colorAxisTitle(colorAxisConfig)}</Text>
                    ) : (
                      <AxisChoice
                        value={colorAxisConfig}
                        fixed={["Activity", "Resource"]}
                        defaultAttribute="concept:name"
                        onChange={(c) => setAxis({ color: c as DottedChartColorAxis })}
                      />
                    )}
                  </OptionRow>
                </OptionSection>
                <OptionSection title={yAxisConfig === "Case" ? "Cases" : "Rows"}>
                  <OptionRow label="Order by">
                    <Select.Root
                      size="1"
                      value={caseOrder}
                      onValueChange={(v) => setCaseOrder(v as DottedChartCaseOrder)}
                      disabled={fixed("caseOrder")}
                    >
                      <Select.Trigger variant="surface" style={{ width: "100%" }} />
                      <Select.Content>
                        {orderOptions.map((o) => (
                          <Select.Item key={o} value={o}>
                            {caseOrderText(o, yAxisConfig === "Case").label}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </Select.Root>
                  </OptionRow>
                  <OptionRow label="Direction">
                    <Segmented
                      value={direction}
                      options={DIRECTIONS}
                      onChange={setDirection}
                      disabled={fixed("direction")}
                      fill
                      aria-label="Direction"
                    />
                  </OptionRow>
                  <Text size="1" color="gray" style={{ marginTop: -4 }}>
                    {direction === "up"
                      ? `${orderText.low} at the bottom, ${orderText.high} at the top.`
                      : `${orderText.low} at the top, ${orderText.high} at the bottom.`}
                  </Text>
                  <OptionRow label="Row labels">
                    <Switch
                      size="1"
                      checked={showRowLabels}
                      onCheckedChange={setShowRowLabels}
                      disabled={fixed("rowLabels")}
                    />
                  </OptionRow>
                </OptionSection>
                <OptionSection title="Dots">
                  <OptionRow label="Size">
                    <Segmented
                      value={autoSize ? "auto" : "fixed"}
                      options={DOT_SIZES}
                      onChange={(v) => setAutoSize(v === "auto")}
                      disabled={fixed("autoDotSize")}
                      fill
                      aria-label="Dot size"
                    />
                  </OptionRow>
                  {autoSize ? (
                    <OptionSlider
                      label="Scale"
                      value={autoScale}
                      min={0.3}
                      max={3}
                      step={0.1}
                      format={(v) => `${v.toFixed(1)}x`}
                      onChange={setAutoScale}
                      disabled={fixed("autoDotScale")}
                    />
                  ) : (
                    <OptionSlider
                      label="Diameter"
                      value={markerSize}
                      min={1}
                      max={15}
                      step={1}
                      format={(v) => `${v}px`}
                      onChange={setMarkerSize}
                      disabled={fixed("markerSize")}
                    />
                  )}
                  <OptionSlider
                    label="Opacity"
                    value={markerOpacity}
                    min={1}
                    max={100}
                    step={1}
                    format={(v) => `${Math.round(v)}%`}
                    onChange={setMarkerOpacity}
                    disabled={fixed("markerOpacity")}
                  />
                  <OptionRow label="Hover details">
                    <Switch
                      size="1"
                      checked={hoverEnabled}
                      onCheckedChange={setHoverEnabled}
                      disabled={fixed("hoverEnabled")}
                    />
                  </OptionRow>
                </OptionSection>
              </div>
            </Popover.Content>
          </Popover.Root>
          {(zoom.x || zoom.y) && (
            <Button
              size="1"
              variant="soft"
              color="gray"
              onClick={() => {
                setZoom({ x: null, y: null });
                setZoomReset((k) => k + 1);
              }}
            >
              Reset zoom
            </Button>
          )}
        </Toolbar>
      </div>
      {error ? (
        <div style={{ flex: 1, margin: "0 0.5rem", position: "relative", minHeight: "20rem" }}>
          <ErrorState error={error} onRetry={onRetry} />
        </div>
      ) : loading || plotData === undefined ? (
        <div style={{ flex: 1, margin: "0 0.5rem", position: "relative", minHeight: "20rem" }}>
          <LoadingState label="computing dotted chart" slowAfterMs={8000} />
        </div>
      ) : (
        <div
          ref={setPlotBox}
          style={{ flex: 1, margin: "0 0.5rem", position: "relative", minHeight: "20rem" }}
        >
          <Plot
            divId={plotID.current}
            onRelayout={handleRelayout}
            data={plotData}
            layout={layout}
            config={config}
            style={{ width: "100%", height: "100%" }}
            useResizeHandler
          />
        </div>
      )}
    </div>
  );
}

export { TIMESTAMP_KEY as DOTTED_CHART_TIMESTAMP_KEY };

function OptionSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <Text
        size="1"
        weight="medium"
        color="gray"
        style={{ textTransform: "uppercase", letterSpacing: "0.04em" }}
      >
        {title}
      </Text>
      {children}
    </section>
  );
}

function OptionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "88px 1fr", alignItems: "center", gap: 8 }}>
      <Text size="2">{label}</Text>
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>{children}</div>
    </div>
  );
}

function OptionSlider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  return (
    <OptionRow label={label}>
      <Slider
        size="1"
        radius="full"
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={(v) => onChange(v[0]!)}
        disabled={disabled}
      />
      <Text
        size="1"
        color="gray"
        style={{ width: 40, flexShrink: 0, textAlign: "right", fontVariantNumeric: "tabular-nums" }}
      >
        {format(value)}
      </Text>
    </OptionRow>
  );
}

type AxisValue = string | { EventAttribute: string } | { CaseAttribute: string };

/** A fixed choice (e.g. "Case") or a case/event attribute typed by name. */
function AxisChoice({
  value,
  fixed,
  defaultAttribute,
  onChange,
}: {
  value: AxisValue;
  fixed: string[];
  defaultAttribute: string;
  onChange: (v: AxisValue) => void;
}) {
  const kind =
    typeof value === "string" ? value : "CaseAttribute" in value ? "CaseAttribute" : "EventAttribute";
  const attribute =
    typeof value === "string" ? null : "CaseAttribute" in value ? value.CaseAttribute : value.EventAttribute;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%" }}>
      <Select.Root
        size="1"
        value={kind}
        onValueChange={(k) =>
          onChange(
            k === "CaseAttribute"
              ? { CaseAttribute: defaultAttribute }
              : k === "EventAttribute"
                ? { EventAttribute: defaultAttribute }
                : k,
          )
        }
      >
        <Select.Trigger variant="surface" style={{ width: "100%" }} />
        <Select.Content>
          {fixed.map((f) => (
            <Select.Item key={f} value={f}>
              {f}
            </Select.Item>
          ))}
          <Select.Item value="CaseAttribute">Case attribute...</Select.Item>
          <Select.Item value="EventAttribute">Event attribute...</Select.Item>
        </Select.Content>
      </Select.Root>
      {attribute !== null && (
        <TextField.Root
          key={kind}
          size="1"
          defaultValue={attribute}
          placeholder="Attribute name"
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) =>
            onChange(
              kind === "CaseAttribute"
                ? { CaseAttribute: e.target.value }
                : { EventAttribute: e.target.value },
            )
          }
        />
      )}
    </div>
  );
}
