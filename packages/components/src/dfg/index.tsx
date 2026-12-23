import { type ReactNode, useCallback, useMemo } from "react";
import { FrequencyPicker } from "../inputs/FrequencyPicker";
import { isFixedControl, useControls } from "../viewer/view-state";
import { LegendItem } from "../kit";
import { type FlowProps, useViewerConfig, type ViewerProps } from "../viewer/viewer-config";
import {
  DEFAULT_DFG_CONTROLS,
  DEFAULT_OC_DFG_CONTROLS,
  type DfgControls,
  graphControls,
  type OcDfgControls,
} from "./controls";
import type { Dfg, OcDfg } from "../viz/types";
import { type ActivityBadge, type DfgArcFilter, DfgGraph } from "./DfgGraph";
import { shadeHex } from "./util/colors";
import type { DfPerformance, OcelDfPerformance } from "./util/performance-types";
import { type DfgInput, normalizeDfg, normalizeOcDfg, type OcDfgInput } from "./normalize";
import { caseArcs, type DfgSource, ocActivityCounts, ocArcs } from "./viz-layout";

export type { Dfg, OcDfg } from "../viz/types";
export {
  type DfgCounts,
  type DfgInput,
  type DfgRelationInput,
  type NormalizedDfg,
  type NormalizedOcDfg,
  normalizeDfg,
  normalizeOcDfg,
  type OcDfgInput,
} from "./normalize";
export type { DfgSource } from "./viz-layout";
export type { DfgArcFilter } from "./DfgGraph";
export { type ArcFilter, connectedArcs, topArcs } from "./arc-filter";
export type { DfgArc, DfgArcKind, DfgMetric } from "./util/dfg-model";

export {
  type DfgControls,
  type DfgDiffControls,
  DEFAULT_DFG_CONTROLS,
  DEFAULT_DFG_DIFF_CONTROLS,
  DEFAULT_OC_DFG_CONTROLS,
  type OcDfgControls,
} from "./controls";

interface DfgViewProps<C> {
  /** Controlled fields of the view's state; every field left out is kept by the view (in the view
   *  state if a `ViewStateProvider` is present). */
  controls?: Partial<C>;
  /** Start values of the fields that are not controlled, like `defaultValue` on an input. A value
   *  in the view state takes precedence. Read on the first render only. */
  defaultControls?: Partial<C>;
  /** Called with the full state on every change, controlled fields included. */
  onControlsChange?: (next: C) => void;
  /** Show the settings card (direction, edge slider, metric). Default true. */
  settings?: boolean;
  /** Which arcs are drawn: "top" (the slider's N most frequent per object type), "connected" (those
   *  plus the arcs that keep every activity connected to start and end), "all" (no slider), or an
   *  {@link ArcFilter}. Default "top". */
  arcFilter?: DfgArcFilter;
  /** Object types drawn as dots on activities, e.g., a Reflow mapping's non-flow types. */
  badges?: Record<string, ActivityBadge[]>;
  /** Extra UI floating in the top-left corner, e.g., an annotation picker. */
  topLeftExtra?: ReactNode;
  /** Settings of the React Flow canvas that replace the view's own (see {@link FlowProps}). */
  flowProps?: FlowProps;
  /** Export-registry key; override to avoid a collision when multiple viewers share one export frame. */
  exportKey?: string;
}
export type { DfArcDuration, DfPerformance, OcelDfPerformance } from "./util/performance-types";

/** Extra props for the case-centric DFG viewer. `data` is a rust4pm {@link Dfg} or a
 *  {@link DfgInput}: names without counts draw every activity and arc unlabeled, with no edge
 *  slider. View-state keys ({@link DfgControls}): `direction`, `edgeSlider`, `metric`. One
 *  `ViewStateProvider` serves one view. */
export interface DFGViewerProps extends ViewerProps<Dfg | DfgInput>, DfgViewProps<DfgControls> {
  /** Durations of the directly-follows arcs, matched by `source`/`target` (see
   *  {@link DfPerformance}); arcs without an entry, and the start/end arcs, carry none. Enables the
   *  frequency/performance toggle and the duration heatmap; omit to show frequency only. The arcs
   *  start labeled by count (`controls.metric`). Clicking an activity calls `onSelect` with
   *  scope `"activity"`. */
  performance?: DfPerformance;
}

/**
 * Directly-follows graph of an event log, with a settings card for direction, edge slider and metric.
 * Honors: colorOf, format.duration, onSelect (activity), actions, onElementContextMenu, viz, routing.
 */
export function DFGViewer(props: DFGViewerProps) {
  const { data: input, performance, settings, arcFilter, badges, topLeftExtra, flowProps, exportKey } = props;
  const cfg = useViewerConfig(props);
  const [controls, setControls] = useControls(DEFAULT_DFG_CONTROLS, props);
  const fixed = fixedDfgControls(props.controls, props.onControlsChange);
  const otColor = useCallback((ot: string) => cfg.colorOf?.("objectType", ot) ?? "#888888", [cfg.colorOf]);

  const actHex = useCallback((act: string) => cfg.colorOf?.("activity", act) ?? "#888888", [cfg.colorOf]);
  const actForeground = useCallback((act: string) => shadeHex(actHex(act), "foreground"), [actHex]);
  const { dfg: data, counted } = useMemo(() => normalizeDfg(input), [input]);
  const source = useMemo<DfgSource>(() => ({ kind: "dfg", data }), [data]);
  const arcs = useMemo(() => caseArcs(data, performance), [data, performance]);

  return (
    <DfgGraph
      source={source}
      arcs={arcs}
      activityCounts={data.activities}
      {...graphControls(controls, setControls, fixed)}
      settings={settings}
      arcFilter={arcFilter}
      counted={counted}
      heatmap
      activityColor={actHex}
      activityForeground={actForeground}
      typeColor={otColor}
      badges={badges}
      topLeftExtra={topLeftExtra}
      formatDuration={cfg.format?.duration}
      onSelect={cfg.onSelect}
      actions={cfg.actions}
      onElementContextMenu={cfg.onElementContextMenu}
      viz={cfg.viz}
      routing={cfg.routing}
      flowProps={flowProps}
      exportKey={exportKey}
    />
  );
}

/** Extra props for the OC-DFG viewer. `data` is a rust4pm {@link OcDfg} or an {@link OcDfgInput}
 *  (see {@link DFGViewerProps} for names without counts). `performance` enables the
 *  frequency/performance toggle; omit to show frequency only. With `settings={false}` the
 *  object-type chips are hidden too (they sit in the settings card); pick the types through
 *  `controls.selectedTypes` then. View-state keys ({@link OcDfgControls}): `direction`,
 *  `edgeSlider`, `metric`, `selectedTypes`. One `ViewStateProvider` serves one view. */
export interface OCDFGViewerProps extends ViewerProps<OcDfg | OcDfgInput>, DfgViewProps<OcDfgControls> {
  performance?: OcelDfPerformance;
  /** Objects per object type, to rank the object-type chips. Without it they rank by arc count. */
  objectCounts?: Record<string, number>;
}

function fixedDfgControls<C extends DfgControls>(
  controls: Partial<C> | undefined,
  onControlsChange: ((next: C) => void) | undefined,
) {
  const f = (k: keyof DfgControls) => isFixedControl(controls, onControlsChange, k);
  return { direction: f("direction"), edgeSlider: f("edgeSlider"), metric: f("metric") };
}

/** The summed count of an object type's arcs. */
function arcTotal(dfg: Dfg | undefined): number {
  if (!dfg) return 0;
  const sum = (counts: Record<string, number>) => Object.values(counts).reduce((s, c) => s + c, 0);
  return (
    dfg.directly_follows_relations.reduce((s, [, c]) => s + c, 0) +
    sum(dfg.start_activities) +
    sum(dfg.end_activities)
  );
}

/**
 * Object-centric directly-follows graph: arcs take their object type's color, and the object-type
 * chips in the settings card pick the types drawn.
 * Honors: colorOf, format.duration, onSelect (activity), actions, onElementContextMenu, viz, routing.
 */
export function OCDFGViewer(props: OCDFGViewerProps) {
  const {
    data: input,
    performance,
    objectCounts,
    settings = true,
    arcFilter,
    badges,
    topLeftExtra,
    flowProps,
    exportKey,
  } = props;
  const cfg = useViewerConfig(props);
  const { ocdfg: data, counted } = useMemo(() => normalizeOcDfg(input), [input]);
  const [controls, setControls] = useControls(DEFAULT_OC_DFG_CONTROLS, props);
  const fixed = fixedDfgControls(props.controls, props.onControlsChange);
  const actHex = useCallback((act: string) => cfg.colorOf?.("activity", act) ?? "#888888", [cfg.colorOf]);
  const actForeground = useCallback((act: string) => shadeHex(actHex(act), "foreground"), [actHex]);
  const otColor = useCallback((ot: string) => cfg.colorOf?.("objectType", ot) ?? "#888888", [cfg.colorOf]);

  const objectTypes = useMemo(() => Object.keys(data.object_type_to_dfg).sort(), [data]);
  const rankOf = useMemo(() => {
    const ranks = new Map(
      objectTypes.map((ot) => [
        ot,
        objectCounts ? (objectCounts[ot] ?? 0) : counted ? arcTotal(data.object_type_to_dfg[ot]) : 0,
      ]),
    );
    return (ot: string) => ranks.get(ot) ?? 0;
  }, [objectTypes, objectCounts, data, counted]);

  const userSelectedTypes = controls.selectedTypes;
  const selectedTypes = useMemo<Set<string>>(() => {
    if (userSelectedTypes !== null) return new Set(userSelectedTypes);
    const ranked = [...objectTypes].sort((a, b) => rankOf(b) - rankOf(a));
    return new Set(ranked.slice(0, 3));
  }, [userSelectedTypes, objectTypes, rankOf]);

  const updateSelectedTypes = (updater: Set<string> | ((prev: Set<string>) => Set<string>)) => {
    const current = userSelectedTypes !== null ? new Set(userSelectedTypes) : selectedTypes;
    const next = typeof updater === "function" ? updater(current) : updater;
    setControls({ selectedTypes: [...next] });
  };

  const types = useMemo(() => objectTypes.filter((t) => selectedTypes.has(t)), [objectTypes, selectedTypes]);
  const source = useMemo<DfgSource>(() => ({ kind: "ocdfg", data, types }), [data, types]);
  const arcs = useMemo(() => ocArcs(data, types, performance), [data, types, performance]);
  const activityCounts = useMemo(() => ocActivityCounts(data, types), [data, types]);
  const objectTotal = objectCounts ? types.reduce((s, t) => s + (objectCounts[t] ?? 0), 0) : undefined;

  const chips = isFixedControl(props.controls, props.onControlsChange, "selectedTypes") ? (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "4px 8px 8px" }}>
      <span style={{ fontSize: 12, color: "var(--gray-10)" }}>Object types</span>
      {types.length === 0 && <span style={{ fontSize: 12, color: "var(--gray-9)" }}>None</span>}
      {types.map((t) => (
        <LegendItem key={t} color={otColor(t)} label={t} />
      ))}
    </div>
  ) : (
    <div>
      <FrequencyPicker
        items={
          objectCounts != null || counted
            ? objectTypes.map((ot) => ({ key: ot, count: rankOf(ot) }))
            : objectTypes
        }
        value={selectedTypes}
        onChange={updateSelectedTypes}
        scope="objectType"
        colorOf={(_scope, key) => otColor(key)}
        emptyText="No object types"
      />
      {objectTotal !== undefined && (
        <div className="text-center text-(--gray-9) text-[10px] mb-4 -mt-2">
          <div>
            {objectTotal.toLocaleString("en")} object{objectTotal === 1 ? "" : "s"}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <DfgGraph
      source={source}
      arcs={arcs}
      activityCounts={activityCounts}
      {...graphControls(controls, setControls, fixed)}
      settings={settings}
      arcFilter={arcFilter}
      counted={counted}
      activityColor={actHex}
      activityForeground={actForeground}
      typeColor={otColor}
      formatDuration={cfg.format?.duration}
      topRightExtra={settings ? chips : undefined}
      topLeftExtra={topLeftExtra}
      badges={badges}
      onSelect={cfg.onSelect}
      actions={cfg.actions}
      onElementContextMenu={cfg.onElementContextMenu}
      viz={cfg.viz}
      routing={cfg.routing}
      flowProps={flowProps}
      exportKey={exportKey}
    />
  );
}
export {
  DfgDiffViewer,
  type DfgDiffViewerProps,
  type DfgComparison,
  type ComparedArc,
  compareDfgs,
} from "./DfgDiff";
