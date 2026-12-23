import { createContext, useContext } from "react";
import type { ViolationBadge } from "./viz-layout";

/** Resolve a name (activity or object type) to a hex color, in the shade `mode` (default
 *  `"normal"`). Unlike the scope-based `ColorResolver` of `ViewerConfig`, it is bound to one scope
 *  and must return a color. */
export type ShadedColorResolver = (
  name: string,
  mode?: "normal" | "foreground" | "light" | "surface",
) => string;
export type ColorResolver = ShadedColorResolver;

interface VizContextValue {
  /** Resolver for activity colors, provided by the host app (e.g. a persisted store). */
  activityColor: ColorResolver;
  /** Resolver for object-type colors, usually backed by the same store as activities. */
  objectTypeColor: ColorResolver;
  /** Set of currently hidden object types (constraints touching only these are hidden). */
  hiddenObjectTypes: Set<string>;
  /** Set of currently hidden arc types. */
  hiddenArcTypes: Set<string>;
  /** Currently focused node id (click-to-focus), or null. */
  focusedNodeId: string | null;
  /** Currently hovered node id, or null. */
  hoveredNodeId: string | null;
  /** Event-type occurrence counts from the OCEL (activity -> count). */
  eventTypeCounts: Record<string, number>;
  /** Render object involvement as ∀/ALL()/ANY() text notation instead of quantifier dots. */
  showTextLabels: boolean;
  /** Hover actions on an activity without content editing: project it away, or keep only it and its
   *  neighbors. */
  onHideActivity?: (activity: string) => void;
  onFocusActivity?: (activity: string) => void;
  /** Open an activity's statistics; absent without a statistics source. */
  onActivityStats?: (activity: string) => void;
  /** Open the violations of the constraint drawn as model edge `edgeId`; absent without a host for it. */
  onExploreArc?: (edgeId: string) => void;
  /** Receives each arc's violation badges as drawn, or null when it draws none, for the export. */
  reportBadges?: (edgeId: string, badges: ViolationBadge[] | null) => void;
}

const neutralResolver: ColorResolver = () => "#6b7280";

const VizContext = createContext<VizContextValue>({
  activityColor: neutralResolver,
  objectTypeColor: neutralResolver,
  hiddenObjectTypes: new Set(),
  hiddenArcTypes: new Set(),
  focusedNodeId: null,
  hoveredNodeId: null,
  eventTypeCounts: {},
  showTextLabels: false,
});

export const VizProvider = VizContext.Provider;

export function useVizContext() {
  return useContext(VizContext);
}
