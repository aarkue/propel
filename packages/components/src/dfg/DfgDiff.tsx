import { Flex, Text } from "@r4pm/components/ui";
import { type ReactNode, useCallback, useMemo } from "react";
import { fmtInt, LegendItem } from "../kit";
import { isFixedControl, useControls } from "../viewer/view-state";
import { type FlowProps, useViewerConfig, type ViewerProps } from "../viewer/viewer-config";
import { DEFAULT_DFG_DIFF_CONTROLS, type DfgDiffControls } from "./controls";
import type { Dfg } from "../viz/types";
import { DfgGraph } from "./DfgGraph";
import { colorToHex, shadeHex } from "./util/colors";
import { DFG_END_ID, DFG_START_ID, type DfgArc } from "./util/dfg-model";
import type { ComparedArc, DfgComparison } from "./compare";
import { type ArcLook, caseArcs, type DfgSource } from "./viz-layout";

export { type ComparedArc, compareDfgs, type DfgComparison } from "./compare";

/** View-state keys ({@link DfgDiffControls}): `direction`, `edgeSlider`. One `ViewStateProvider`
 *  serves one view. */
export interface DfgDiffViewerProps extends ViewerProps<DfgComparison> {
  /** A caveat shown at the bottom left of the canvas. */
  note?: ReactNode;
  /** Controlled fields of the view's state; every field left out is kept by the view. */
  controls?: Partial<DfgDiffControls>;
  /** Start values of the fields that are not controlled, like `defaultValue` on an input. A value
   *  in the view state takes precedence. Read on the first render only. */
  defaultControls?: Partial<DfgDiffControls>;
  /** Called with the full state on every change, controlled fields included. */
  onControlsChange?: (next: DfgDiffControls) => void;
  /** Show the settings card (direction, edge slider). Default true. */
  settings?: boolean;
  /** Show the legend (the two sides, the arc colors). Default true. */
  legend?: boolean;
  /** Settings of the React Flow canvas that replace the view's own (see {@link FlowProps}). */
  flowProps?: FlowProps;
  /** Export-registry key; override to avoid a collision when multiple viewers share one export frame. */
  exportKey?: string;
}

// `arcLook` replaces the metric (DfgGraph then ignores it and hides its picker).
const noMetricChange = () => {};

const MORE = colorToHex("orange");
const LESS = colorToHex("blue");
const SAME = "#9ca3af";

const arcId = (kind: string, from: string, to: string) => `${kind}\u0000${from}\u0000${to}`;

/** Both sides as one DFG with summed counts, so the layout and edge slider see every arc. */
function unionDfg(c: DfgComparison): Dfg {
  const sum = (kind: ComparedArc["kind"]) =>
    Object.fromEntries(
      c.arcs.filter((a) => a.kind === kind).map((a) => [kind === "start" ? a.to : a.from, a.a + a.b]),
    );
  return {
    activities: Object.fromEntries(c.activities.map((a) => [a.activity, a.a + a.b])),
    directly_follows_relations: c.arcs
      .filter((a) => a.kind === "follows")
      .map((a) => [[a.from, a.to], a.a + a.b] as [[string, string], number]),
    start_activities: sum("start"),
    end_activities: sum("end"),
  } as Dfg;
}

/** Relative change of an arc's occurrences per case from A to B, as a label. */
function changeLabel(fa: number, fb: number): string {
  if (fa === 0) return "new";
  if (fb === 0) return "gone";
  const r = (fb - fa) / fa;
  if (Math.abs(r) < 0.005) return "=";
  return `${r > 0 ? "+" : ""}${(r * 100).toFixed(Math.abs(r) < 0.1 ? 1 : 0)}%`;
}

/**
 * The DFGs of two logs (or periods) on one layout. Arcs are compared by their occurrences per case,
 * or by raw occurrences without `a_cases`/`b_cases`. Orange arcs occur more often in B and blue
 * arcs less often. The line width grows with the change. {@link compareDfgs} builds the
 * comparison from two DFGs.
 * Honors: colorOf, onSelect (activity), actions, onElementContextMenu, viz, routing.
 */
export function DfgDiffViewer(props: DfgDiffViewerProps) {
  const { data, note, settings, legend: showLegend = true, flowProps, exportKey } = props;
  const cfg = useViewerConfig(props);
  const [controls, setControls] = useControls(DEFAULT_DFG_DIFF_CONTROLS, props);
  const dfg = useMemo(() => unionDfg(data), [data]);
  const source = useMemo<DfgSource>(() => ({ kind: "dfg", data: dfg }), [dfg]);
  const arcs = useMemo(() => caseArcs(dfg), [dfg]);
  const byId = useMemo(() => new Map(data.arcs.map((a) => [arcId(a.kind, a.from, a.to), a])), [data.arcs]);
  const perCase = data.a_cases != null && data.b_cases != null;
  const share = useCallback(
    (a: ComparedArc) =>
      perCase
        ? ([a.a / Math.max(1, data.a_cases ?? 1), a.b / Math.max(1, data.b_cases ?? 1)] as const)
        : ([a.a, a.b] as const),
    [perCase, data.a_cases, data.b_cases],
  );
  const maxDelta = useMemo(
    () => data.arcs.reduce((m, a) => Math.max(m, Math.abs(share(a)[1] - share(a)[0])), 1e-9),
    [data.arcs, share],
  );
  const arcLook = useCallback(
    (arc: DfgArc): ArcLook => {
      const from = arc.from === DFG_START_ID ? "" : arc.from;
      const to = arc.to === DFG_END_ID ? "" : arc.to;
      const c = byId.get(arcId(arc.kind, from, to));
      if (!c) return { label: "", width: 1.5 };
      const [fa, fb] = share(c);
      const t = Math.abs(fb - fa) / maxDelta;
      const label = changeLabel(fa, fb);
      return {
        label,
        width: 1.5 + 4.5 * Math.sqrt(t),
        heat: label === "=" ? SAME : fb > fa ? MORE : LESS,
      };
    },
    [byId, share, maxDelta],
  );
  const actHex = useCallback((act: string) => cfg.colorOf?.("activity", act) ?? "#888888", [cfg.colorOf]);
  const actForeground = useCallback((act: string) => shadeHex(actHex(act), "foreground"), [actHex]);

  const summary = useMemo(() => {
    const follows = data.arcs.filter((a) => a.kind === "follows");
    let up: ComparedArc | undefined;
    let down: ComparedArc | undefined;
    const delta = (a: ComparedArc) => share(a)[1] - share(a)[0];
    for (const a of follows) {
      if (!up || delta(a) > delta(up)) up = a;
      if (!down || delta(a) < delta(down)) down = a;
    }
    return {
      onlyA: follows.filter((a) => a.b === 0).length,
      onlyB: follows.filter((a) => a.a === 0).length,
      up: up && delta(up) > 0 ? { arc: up, d: delta(up) } : undefined,
      down: down && delta(down) < 0 ? { arc: down, d: delta(down) } : undefined,
    };
  }, [data.arcs, share]);
  const change = (d: number) => {
    const n = perCase ? d * 100 : d;
    return `${n > 0 ? "+" : ""}${Math.abs(n) < 10 ? n.toFixed(1) : fmtInt(Math.round(n))}`;
  };
  const arcName = (a: ComparedArc) => `${a.from} → ${a.to}`;

  const legend = (
    <Flex direction="column" gap="2" p="2">
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
        {perCase && <Stat label="Cases in A" value={fmtInt(data.a_cases ?? 0)} />}
        {perCase && <Stat label="Cases in B" value={fmtInt(data.b_cases ?? 0)} />}
        <Stat label="Only in A" value={fmtInt(summary.onlyA)} hint="arcs" />
        <Stat label="Only in B" value={fmtInt(summary.onlyB)} hint="arcs" />
        {summary.up && (
          <Stat
            wide
            label={`Largest increase${perCase ? " per 100 cases" : ""}`}
            value={change(summary.up.d)}
            color="var(--orange-11)"
            hint={arcName(summary.up.arc)}
          />
        )}
        {summary.down && (
          <Stat
            wide
            label={`Largest decrease${perCase ? " per 100 cases" : ""}`}
            value={change(summary.down.d)}
            color="var(--blue-11)"
            hint={arcName(summary.down.arc)}
          />
        )}
      </div>
      <span style={{ height: 1, background: "var(--gray-a5)" }} />
      <Side letter="A" label={data.a_label} />
      <Side letter="B" label={data.b_label} />
      <LegendItem color={MORE} label="More often in B" shape="line" />
      <LegendItem color={LESS} label="Less often in B" shape="line" />
    </Flex>
  );

  const graph = (
    <DfgGraph
      source={source}
      arcs={arcs}
      activityCounts={dfg.activities}
      metric="count"
      onMetricChange={noMetricChange}
      direction={controls.direction}
      onDirectionChange={(direction) => setControls({ direction })}
      edgeSlider={controls.edgeSlider}
      onEdgeSliderChange={(edgeSlider) => setControls({ edgeSlider })}
      fixed={{
        direction: isFixedControl(props.controls, props.onControlsChange, "direction"),
        edgeSlider: isFixedControl(props.controls, props.onControlsChange, "edgeSlider"),
      }}
      settings={settings}
      activityColor={actHex}
      activityForeground={actForeground}
      topRightExtra={showLegend ? legend : undefined}
      onSelect={cfg.onSelect}
      actions={cfg.actions}
      onElementContextMenu={cfg.onElementContextMenu}
      viz={cfg.viz}
      routing={cfg.routing}
      arcLook={arcLook}
      flowProps={flowProps}
      exportKey={exportKey}
    />
  );

  return (
    <div style={{ height: "100%", minHeight: 0, position: "relative" }}>
      {graph}
      {note && (
        <Text
          size="1"
          color="gray"
          style={{ position: "absolute", left: 12, bottom: 10, maxWidth: 420, pointerEvents: "none" }}
        >
          {note}
        </Text>
      )}
    </div>
  );
}

function Stat(props: { label: string; value: string; hint?: string; color?: string; wide?: boolean }) {
  return (
    <div
      style={{
        gridColumn: props.wide ? "span 2" : undefined,
        padding: "3px 6px",
        borderRadius: 6,
        background: "var(--gray-a2)",
        minWidth: 0,
      }}
    >
      <Text as="div" size="1" color="gray" style={{ fontSize: 10, lineHeight: "14px" }}>
        {props.label}
      </Text>
      <Text as="div" size="2" truncate title={props.hint}>
        <span style={{ fontWeight: 600, color: props.color, fontVariantNumeric: "tabular-nums" }}>
          {props.value}
        </span>
        {props.hint && <span style={{ fontSize: 11, color: "var(--gray-11)" }}> {props.hint}</span>}
      </Text>
    </div>
  );
}

function Side({ letter, label }: { letter: string; label: string }) {
  return (
    <Flex align="center" gap="2" style={{ minWidth: 0 }}>
      <span
        style={{
          flex: "none",
          width: 18,
          height: 18,
          borderRadius: 5,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 11,
          fontWeight: 700,
          background: "var(--gray-a4)",
          color: "var(--gray-12)",
        }}
      >
        {letter}
      </span>
      <Text size="1" weight="medium" truncate title={label}>
        {label}
      </Text>
    </Flex>
  );
}
