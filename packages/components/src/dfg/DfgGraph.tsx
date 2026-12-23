import { Card } from "@r4pm/components/ui";
import {
  Handle,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useIsDarkMode } from "../viewer/dark-mode";
import { useRegisterExport, type VectorExportSource } from "../viewer/export";
import {
  colorForKey,
  asFlowProps,
  type EdgeRouting,
  type FlowProps,
  type LayoutDirection,
  type ViewerAction,
  type ViewerTarget,
} from "../viewer/viewer-config";
import type { Point, VizTransport } from "../viz";
import { DFG_EDGE_TYPES, type DfgEdgeType } from "./DfgEdge";
import DfgSettings from "./DfgSettings";
import { useElementMenu } from "../viewer/element-menu";
import { BADGE_ROW_HEIGHT, BadgeRow, type TypeBadge } from "../shared/type-badges";
import { DEFAULT_ARC_COLOR, flattenColor, mix } from "./util/colors";
import type { DfgArc, DfgMetric } from "./util/dfg-model";
import { type ArcFilter, connectedArcs, topArcs } from "./arc-filter";
import type { DfgFixedControls } from "./controls";
import {
  type ArcLook,
  arcLooks,
  availableMetrics,
  type DfgSource,
  dfgBuildOptions,
  dfgOverrides,
  dfgSvg,
  type EdgeRoute,
  edgeRoutes,
  type LaidDfg,
  layoutDfg,
  rerouteDfg,
  type ShownDfg,
  selectArcs,
  sliderSteps,
  shownModel,
  shownRoute,
  sourceCounter,
  sourceHasTerminals,
} from "./viz-layout";

/** `count` is null for a DFG without counts. */
type ActivityNodeData = { activity: string; count: number | null };

/** An object type drawn on an activity, e.g., one of a Reflow mapping's. */
export type ActivityBadge = TypeBadge;

/** `group` is the object type of an OC-DFG terminal. */
type TerminalNodeData = { kind: "start" | "end"; group?: string };
type DfgActivityNode = Node<ActivityNodeData, "activity">;
type DfgTerminalNode = Node<TerminalNodeData, "terminal">;
type DfgFlowNode = DfgActivityNode | DfgTerminalNode;

/** ReactFlow node components can't take arbitrary props, so their color resolver + click/menu
 *  handlers arrive through context. */
interface DfgNodeContextValue {
  activityColor: (act: string) => string;
  activityForeground: (act: string) => string;
  typeColor?: (objectType: string) => string;
  badges?: Record<string, ActivityBadge[]>;
  onActivityClick?: (act: string) => void;
  onActivityContextMenu?: (act: string, e: { clientX: number; clientY: number }) => void;
}
const DfgNodeContext = createContext<DfgNodeContextValue>({
  activityColor: () => "#9ca3af",
  activityForeground: () => "#374151",
});

const hiddenHandles = (
  <>
    <Handle type="source" position={Position.Bottom} style={{ opacity: 0 }} isConnectableStart={false} />
    <Handle type="target" position={Position.Top} style={{ opacity: 0 }} isConnectableStart={false} />
  </>
);

function ActivityNode({ data, width, height }: NodeProps<DfgActivityNode>) {
  const ctx = useContext(DfgNodeContext);
  const base = ctx.activityColor(data.activity);
  const row = ctx.badges?.[data.activity];
  return (
    <div
      className="relative font-semibold border-2 rounded-lg px-2 shadow-sm flex flex-col items-center justify-center box-border overflow-hidden"
      style={{
        backgroundColor: `${base}26`,
        borderColor: `color-mix(in srgb, ${base} 80%, transparent)`,
        color: "CanvasText",
        width,
        height,
        paddingBottom: row ? BADGE_ROW_HEIGHT : undefined,
        cursor: ctx.onActivityClick ? "pointer" : undefined,
      }}
      title={data.activity}
      onClick={() => ctx.onActivityClick?.(data.activity)}
      onContextMenu={
        ctx.onActivityContextMenu
          ? (e) => {
              e.preventDefault();
              ctx.onActivityContextMenu?.(data.activity, { clientX: e.clientX, clientY: e.clientY });
            }
          : undefined
      }
    >
      <div
        className="text-center leading-tight font-bold text-[12px]"
        style={{
          color: ctx.activityForeground(data.activity),
          wordBreak: "break-word",
          display: "-webkit-box",
          WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
        }}
      >
        {data.activity}
      </div>
      {data.count !== null && (
        <span className="text-[10px] opacity-80 tabular-nums">{data.count.toLocaleString("en")}</span>
      )}
      {row && ctx.typeColor && <BadgeRow badges={row} color={ctx.typeColor} width={width} border={2} />}
      {hiddenHandles}
    </div>
  );
}

/** rust4pm's DFG terminal fills. An OC-DFG's are its object type's color. */
const START_FILL = "#4B9969";
const END_FILL = "#D4001F";

/** rust4pm's terminal: a filled box with a play triangle (start) or a stop square (end). */
function TerminalNode({ data, width, height }: NodeProps<DfgTerminalNode>) {
  const ctx = useContext(DfgNodeContext);
  const start = data.kind === "start";
  let fill = start ? START_FILL : END_FILL;
  let mark = "#ffffff";
  if (data.group !== undefined) {
    fill = ctx.typeColor?.(data.group) ?? colorForKey("objectType", data.group) ?? "#888888";
    mark = mix(flattenColor(fill), "#ffffff", 0.86);
  }
  const r = (height ?? 36) / 4;
  return (
    <div
      title={`${start ? "Start" : "End"}${data.group !== undefined ? `: ${data.group}` : ""}`}
      className="flex items-center justify-center shadow-sm"
      style={{ width, height, backgroundColor: fill, borderRadius: 4 }}
    >
      <svg width={2 * r} height={2 * r} viewBox={`${-r} ${-r} ${2 * r} ${2 * r}`} aria-hidden="true">
        {start ? (
          <polygon points={`${-r},${-r} ${-r},${r} ${r},0`} fill={mark} />
        ) : (
          <rect x={-r} y={-r} width={2 * r} height={2 * r} fill={mark} />
        )}
      </svg>
      {hiddenHandles}
    </div>
  );
}

const DFG_NODE_TYPES = { activity: ActivityNode, terminal: TerminalNode };

/** Which arcs a DFG view draws: "connected" (default) the edge slider's N most frequent per group
 *  plus the arcs that keep every shown activity on a path from start to end (see
 *  {@link connectedArcs}), "top" only the N most frequent, "all" every arc (no slider), or an
 *  {@link ArcFilter}. */
export type DfgArcFilter = "top" | "connected" | "all" | ArcFilter;

export interface DfgGraphProps {
  source: DfgSource;
  /** Every arc of the source (of the shown object types), ranked by the edge slider. */
  arcs: DfgArc[];
  /** How often each activity occurred: shown under its name and the base of `pct_source`. */
  activityCounts: Record<string, number>;
  /** The chosen metric. One without a value for any arc falls back to the first available. */
  metric: DfgMetric;
  onMetricChange: (m: DfgMetric) => void;
  direction: LayoutDirection;
  onDirectionChange: (d: LayoutDirection) => void;
  /** Arcs per group; null picks a size that keeps the initial view readable. */
  edgeSlider: number | null;
  onEdgeSliderChange: (n: number) => void;
  /** Settings-card widgets shown disabled, for fields the host fixes. */
  fixed?: DfgFixedControls;
  /** Which arcs the slider keeps (see `DFGViewerProps.arcFilter`). Default "top". */
  arcFilter?: DfgArcFilter;
  /** Show the settings card (direction, slider, metric). `topRightExtra` stays. Default true. */
  settings?: boolean;
  /** False if the source has no counts (see `normalizeDfg`): no count labels, one arc width, no
   *  edge slider, every arc and activity shown. Default true. */
  counted?: boolean;
  /** Recolor arcs with a duration heatmap (blue->red) under a performance metric. */
  heatmap?: boolean;
  /** Resolves the base color (`#rrggbb`) for an activity node. */
  activityColor: (act: string) => string;
  /** Resolves the foreground/text color for an activity node. */
  activityForeground: (act: string) => string;
  /** An OC-DFG object type's color, for its arcs and terminals. */
  typeColor?: (objectType: string) => string;
  /** Duration formatter for performance metric labels (from shared `format.duration`). */
  formatDuration?: (ms: number) => string;
  /** Extra UI in the top-right settings card, e.g., the OC-DFG object-type chips. */
  topRightExtra?: React.ReactNode;
  /** Extra UI floating in the top-left corner, e.g., an annotation picker. */
  topLeftExtra?: React.ReactNode;
  /** Object types drawn as dots on activities (needs `typeColor`), e.g., a Reflow mapping's. */
  badges?: Record<string, ActivityBadge[]>;
  onSelect?: (s: ViewerTarget) => void;
  /** Right-click actions shown on activity nodes (declarative; viewer renders the menu). */
  actions?: ViewerAction[];
  /** Escape hatch: report a right-click and let the host build a fully custom menu. */
  onElementContextMenu?: (t: ViewerTarget, e: { clientX: number; clientY: number }) => void;
  viz?: VizTransport;
  routing?: EdgeRouting;
  /** Label, width and color of each arc, replacing the metric (whose picker is then hidden). */
  arcLook?: (arc: DfgArc) => ArcLook;
  /** Settings of the React Flow canvas that replace the view's own (see {@link FlowProps}). */
  flowProps?: FlowProps;
  /** Export-registry key; override to avoid a collision when multiple viewers share one export frame. */
  exportKey?: string;
}

/** A laid-out model and what it was laid out from. `routes` are the edges' current routes. `fresh`
 *  counts full layouts, so a re-route keeps the nodes where they are. */
interface Shown {
  model: ShownDfg;
  options: Record<string, unknown>;
  looks: Map<string, ArcLook>;
  laid: LaidDfg;
  routes: EdgeRoute[];
  fresh: number;
}

function flowNodes(laid: LaidDfg, activityCounts: Record<string, number> | null): DfgFlowNode[] {
  return laid.nodes.map((n, i): DfgFlowNode => {
    const { center, size } = laid.layout.nodes[i];
    const common = {
      id: n.id,
      position: { x: center.x - size.width / 2, y: center.y - size.height / 2 },
      width: size.width,
      height: size.height,
    };
    if (n.kind === "activity") {
      const count = activityCounts ? (activityCounts[n.name] ?? 0) : null;
      return { ...common, type: "activity", data: { activity: n.name, count } };
    }
    return {
      ...common,
      type: "terminal",
      data: { kind: n.kind === "end" ? "end" : "start", group: n.group },
    };
  });
}

const centreOf = (n: { position: Point; width?: number; height?: number }): Point => ({
  x: n.position.x + (n.width ?? 0) / 2,
  y: n.position.y + (n.height ?? 0) / 2,
});

/** The full DFG render shell: ReactFlow graph + settings card, advertising a vector export via `useRegisterExport`. */
export function DfgGraph(props: DfgGraphProps) {
  return (
    <ReactFlowProvider>
      <DfgGraphInner {...props} />
    </ReactFlowProvider>
  );
}

function DfgGraphInner({
  source,
  arcs,
  activityCounts,
  metric: chosenMetric,
  onMetricChange,
  direction,
  onDirectionChange,
  edgeSlider,
  onEdgeSliderChange,
  fixed,
  arcFilter = "connected",
  settings = true,
  counted = true,
  heatmap,
  activityColor,
  activityForeground,
  typeColor,
  formatDuration,
  topRightExtra,
  topLeftExtra,
  badges,
  onSelect,
  actions,
  onElementContextMenu,
  viz,
  routing,
  arcLook,
  flowProps,
  exportKey,
}: DfgGraphProps) {
  const { fitView, getNodes } = useReactFlow<DfgFlowNode, DfgEdgeType>();

  const metrics = useMemo(() => availableMetrics(arcs, counted), [arcs, counted]);
  const metric = metrics.includes(chosenMetric) ? chosenMetric : (metrics[0] ?? "count");
  const sliding = counted && arcFilter !== "all";
  const filter =
    arcFilter === "connected" ? connectedArcs : typeof arcFilter === "function" ? arcFilter : topArcs;
  const steps = useMemo(
    () => (sliding ? sliderSteps(arcs, activityCounts, filter) : []),
    [sliding, arcs, activityCounts, filter],
  );
  const selection = useMemo(
    () => selectArcs(arcs, sliding ? edgeSlider : Number.MAX_SAFE_INTEGER, activityCounts, filter, steps),
    [arcs, sliding, edgeSlider, activityCounts, filter, steps],
  );
  const sourceCount = useMemo(() => sourceCounter(arcs, activityCounts), [arcs, activityCounts]);
  const looks = useMemo(
    () =>
      arcLook
        ? new Map(selection.kept.map((a) => [a.key, arcLook(a)]))
        : arcLooks(selection.kept, metric, sourceCount, { formatDuration, heatmap, counted }),
    [selection.kept, metric, sourceCount, formatDuration, heatmap, arcLook, counted],
  );
  const allShown = selection.kept.length >= arcs.length;
  const model = useMemo(
    () => shownModel(source, selection.kept, allShown),
    [source, selection.kept, allShown],
  );
  const terminals = useMemo(() => sourceHasTerminals(source), [source]);
  const options = useMemo(
    () =>
      dfgBuildOptions(model, selection.kept, looks, activityCounts, {
        direction,
        routing,
        badges,
        counts: counted,
        terminals,
      }),
    [model, selection.kept, looks, activityCounts, direction, routing, badges, counted, terminals],
  );
  const empty = useMemo(
    () =>
      (model.kind === "dfg" ? [model.data] : Object.values(model.data.object_type_to_dfg)).every(
        (d) => Object.keys(d.activities).length === 0,
      ),
    [model],
  );
  const requestKey = useMemo(() => JSON.stringify([model, options]), [model, options]);

  const [shown, setShown] = useState<Shown | null>(null);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const [nodes, setNodes, onNodesChange] = useNodesState<DfgFlowNode>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: requestKey captures model and options; relayout only when they change.
  useEffect(() => {
    if (empty) {
      setShown(null);
      return;
    }
    let cancelled = false;
    layoutDfg(viz, model, options, selection.kept)
      .then((laid) => {
        if (cancelled) return;
        setShown((prev) => ({
          model,
          options,
          looks,
          laid,
          routes: edgeRoutes(laid, laid.layout),
          fresh: (prev?.fresh ?? 0) + 1,
        }));
      })
      .catch((e: unknown) => console.error("[DfgGraph] layout failed:", e));
    return () => {
      cancelled = true;
    };
  }, [requestKey, viz]);

  // A full layout places every node anew. A re-route after a drag leaves them where they are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new layout (`fresh`) resets the nodes.
  useEffect(() => {
    if (!shown) {
      setNodes([]);
      return;
    }
    setNodes(flowNodes(shown.laid, counted ? activityCounts : null));
    requestAnimationFrame(() => fitView());
  }, [shown?.fresh]);

  const edges = useMemo<DfgEdgeType[]>(() => {
    if (!shown) return [];
    return shown.laid.edges.map((e, i) => {
      const look = shown.looks.get(e.key);
      const color =
        look?.heat ??
        (e.group !== undefined ? (typeColor?.(e.group) ?? DEFAULT_ARC_COLOR) : DEFAULT_ARC_COLOR);
      return {
        id: `e${i}`,
        source: e.source,
        target: e.target,
        type: "dfg",
        data: { route: shown.routes[i], label: look?.label ?? "", color, width: look?.width ?? 1.5 },
      };
    });
  }, [shown, typeColor]);

  // After a drop, rust4pm re-routes every edge over the current centres. The nodes stay where they
  // were dropped.
  const onNodeDragStop = useCallback(() => {
    const s = shownRef.current;
    if (!s || !viz) return;
    const byId = new Map(getNodes().map((n) => [n.id, n]));
    const centres = s.laid.nodes.map((n, i) => {
      const f = byId.get(n.id);
      return f ? centreOf(f) : s.laid.layout.nodes[i].center;
    });
    rerouteDfg(viz, s.laid, centres)
      .then((layout) => {
        if (!layout || shownRef.current !== s) return;
        setShown({ ...s, routes: edgeRoutes(s.laid, layout) });
      })
      .catch((e: unknown) => console.error("[DfgGraph] reroute failed:", e));
  }, [viz, getNodes]);

  const { contextMenu, menu } = useElementMenu({ actions, onElementContextMenu });
  const activityMenu = useMemo(() => contextMenu("activity"), [contextMenu]);

  const nodeContext = useMemo<DfgNodeContextValue>(
    () => ({
      activityColor,
      activityForeground,
      typeColor,
      badges,
      onActivityClick: onSelect ? (act: string) => onSelect({ scope: "activity", key: act }) : undefined,
      onActivityContextMenu: activityMenu && ((act, e) => activityMenu({ scope: "activity", key: act }, e)),
    }),
    [activityColor, activityForeground, typeColor, badges, onSelect, activityMenu],
  );

  // rust4pm's drawing over the shown positions and polylines, with the screen's colors as overrides.
  // Read live at export time through a ref, so the registered source stays stable.
  const toSvg = async (): Promise<string | null> => {
    const s = shownRef.current;
    if (!s || !viz) return null;
    const byId = new Map(getNodes().map((n) => [n.id, n]));
    const centres = s.laid.nodes.map((n, i) => {
      const f = byId.get(n.id);
      return f ? centreOf(f) : s.laid.layout.nodes[i].center;
    });
    const index = new Map(s.laid.nodes.map((n, i) => [n.id, i]));
    const shownEdges = s.laid.edges.map((e, i) =>
      shownRoute(s.routes[i], centres[index.get(e.source) ?? 0], centres[index.get(e.target) ?? 0]),
    );
    const overrides = dfgOverrides(s.laid, {
      activityColor,
      typeColor: (t) => {
        const color = typeColor?.(t);
        return color && color !== colorForKey("objectType", t) ? color : undefined;
      },
      heat: (key) => s.looks.get(key)?.heat,
    });
    return dfgSvg(viz, s.model, s.options, s.laid, { centres, edges: shownEdges }, overrides);
  };
  const toSvgRef = useRef(toSvg);
  toSvgRef.current = toSvg;
  const exportSource = useMemo<VectorExportSource>(
    () => ({ label: "Directly-follows graph", toSvg: () => toSvgRef.current() }),
    [],
  );
  useRegisterExport(exportKey ?? "dfg", exportSource);
  const colorMode = useIsDarkMode() ? "dark" : "light";

  return (
    <DfgNodeContext.Provider value={nodeContext}>
      <div
        style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", minHeight: 256 }}
      >
        <div
          className="inner-flow relative"
          style={{ flex: "1 1 auto", width: "100%", height: "100%", minHeight: 0 }}
        >
          <ReactFlow
            colorMode={colorMode}
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            nodeTypes={DFG_NODE_TYPES}
            edgeTypes={DFG_EDGE_TYPES}
            onBeforeDelete={async () => false}
            onNodeDragStop={onNodeDragStop}
            nodesConnectable={false}
            className="node-dfg"
            proOptions={{ hideAttribution: true }}
            minZoom={0.05}
            {...asFlowProps<DfgFlowNode, DfgEdgeType>(flowProps)}
          >
            {topLeftExtra && <Panel position="top-left">{topLeftExtra}</Panel>}
            {(settings || topRightExtra) && (
              <Panel position="top-right">
                <Card
                  className=" mt-4 p-1! bg-(--color-panel-translucent) backdrop-blur-sm"
                  style={{ width: topRightExtra ? 180 : 104 }}
                >
                  {topRightExtra}
                  {settings && (
                    <DfgSettings
                      metric={metric}
                      onMetricChange={onMetricChange}
                      edgeSlider={selection.slider}
                      onEdgeSliderChange={onEdgeSliderChange}
                      coverage={selection.coverage}
                      metrics={metrics}
                      showArcFilter={sliding}
                      arcFilterHint={
                        arcFilter === "connected"
                          ? "Most frequent arcs, plus the arcs that keep every activity connected to start and end"
                          : typeof arcFilter === "function"
                            ? "Arcs shown"
                            : undefined
                      }
                      direction={direction}
                      onDirectionChange={onDirectionChange}
                      hideMetrics={arcLook != null}
                      fixed={fixed}
                    />
                  )}
                </Card>
              </Panel>
            )}
          </ReactFlow>
        </div>
        {menu}
      </div>
    </DfgNodeContext.Provider>
  );
}
