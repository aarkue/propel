import type { LayoutDirection } from "../viewer/viewer-config";
import type { DfgMetric } from "./util/dfg-model";

/** The user-adjustable state of a DFG view. Also its view-state keys (see `ViewStateProvider`). */
export interface DfgControls {
  /** Layout flow. Default "TB". */
  direction: LayoutDirection;
  /** Arcs shown per object type (the edge slider); null picks a size that keeps the first view
   *  readable (at most 25 arcs). Default null. */
  edgeSlider: number | null;
  /** What the arc labels show. One without a value for any arc falls back to the first available.
   *  Default "count". */
  metric: DfgMetric;
}

export const DEFAULT_DFG_CONTROLS: DfgControls = { direction: "TB", edgeSlider: null, metric: "count" };

/** {@link DfgControls} of the OC-DFG, plus the object types drawn. */
export interface OcDfgControls extends DfgControls {
  /** The object types drawn; null picks the 3 most frequent (see `objectCounts`). Default null. */
  selectedTypes: string[] | null;
}

export const DEFAULT_OC_DFG_CONTROLS: OcDfgControls = { ...DEFAULT_DFG_CONTROLS, selectedTypes: null };

/** The user-adjustable state of the DFG comparison view. Also its view-state keys. */
export type DfgDiffControls = Pick<DfgControls, "direction" | "edgeSlider">;

export const DEFAULT_DFG_DIFF_CONTROLS: DfgDiffControls = { direction: "TB", edgeSlider: null };

/** Settings-card widgets that show their value without changing it (see `isFixedControl`). */
export type DfgFixedControls = Partial<Record<keyof DfgControls, boolean>>;

/** The controls of a DFG view as `DfgGraph` props. */
export function graphControls(
  controls: DfgControls,
  set: (patch: Partial<DfgControls>) => void,
  fixed?: DfgFixedControls,
) {
  return {
    fixed,
    metric: controls.metric,
    onMetricChange: (metric: DfgMetric) => set({ metric }),
    direction: controls.direction,
    onDirectionChange: (direction: LayoutDirection) => set({ direction }),
    edgeSlider: controls.edgeSlider,
    onEdgeSliderChange: (edgeSlider: number) => set({ edgeSlider }),
  };
}
