import { isFixedControl } from "../viewer/view-state";
import type { LayoutDirection } from "../viewer/viewer-config";

/** The user-adjustable state of the OC-DECLARE view. Also its view-state keys (see
 *  `ViewStateProvider`). Lists, not sets, so the state stays JSON-safe. */
export interface OcDeclareControls {
  /** Layout flow; "TB" fits narrow, page-shaped surfaces. Default "LR". */
  direction: LayoutDirection;
  /** Object involvement as text notation instead of dots. Default false. */
  textLabels: boolean;
  /** Constraint types (`AS`, `EF`, `EP`, `DF`, `DP`) left out. Default none. */
  hiddenArcTypes: string[];
  /** Object types whose involvement is left out. Default none. */
  hiddenObjectTypes: string[];
  /** Activities left out: `OCDeclareViewer` projects them away, `OCDeclareViz` hides their nodes.
   *  Default none. */
  hiddenActivities: string[];
}

export const DEFAULT_OC_DECLARE_CONTROLS: OcDeclareControls = {
  direction: "LR",
  textLabels: false,
  hiddenArcTypes: [],
  hiddenObjectTypes: [],
  hiddenActivities: [],
};

/** Settings that show their value without changing it (see `isFixedControl`). */
export type OcDeclareFixedControls = Partial<Record<keyof OcDeclareControls, boolean>>;

export function fixedOcDeclareControls(
  controls: Partial<OcDeclareControls> | undefined,
  onControlsChange: ((next: OcDeclareControls) => void) | undefined,
): OcDeclareFixedControls {
  return Object.fromEntries(
    (Object.keys(DEFAULT_OC_DECLARE_CONTROLS) as (keyof OcDeclareControls)[]).map((k) => [
      k,
      isFixedControl(controls, onControlsChange, k),
    ]),
  );
}
