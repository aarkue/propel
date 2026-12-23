import type { GraphRequest, Layout, Point, Size } from "../viz/types";

/** The graph parts a layout needs: the events (one box each) and the edges between them. */
interface ExecutionShape {
  events: { activity: string }[];
  edges: { from: number; to: number; objects: string[] }[];
}

/** An event's box, as the engine's `get_execution_graph` sized it. Width by characters, not by
 *  measured text, so the layout matches the engine's. */
const eventSize = (activity: string): Size => ({
  width: Math.min(240, Math.max(96, 7 * Array.from(activity).length + 32)),
  height: 44,
});

/** The graphlay request for an execution graph: one box per event, an edge per pair of
 *  consecutive events weighted by its objects, laid out in layers from left to right. */
export function executionGraphRequest(g: ExecutionShape): GraphRequest {
  return {
    graph: {
      nodes: g.events.map((e) => ({ size: eventSize(e.activity), shape: "box" })),
      edges: g.edges.map((e) => ({ source: e.from, target: e.to, weight: e.objects.length })),
    },
    preset: "layered",
    options: { direction: "leftright" },
  };
}

const LAYER_GAP = 60;
const NODE_GAP = 24;

/** The fallback without rust4pm: each event in the column of its longest path from a first event,
 *  stacked in event order, with straight edges. */
export function executionGraphColumns(g: ExecutionShape): Layout {
  const n = g.events.length;
  const sizes = g.events.map((e) => eventSize(e.activity));
  const rank = new Array<number>(n).fill(0);
  // Events are sorted by time and edges point forward, so one pass in event order settles ranks.
  const out = g.edges.filter((e) => e.from < e.to && e.to < n).sort((a, b) => a.from - b.from || a.to - b.to);
  for (const e of out) rank[e.to] = Math.max(rank[e.to], rank[e.from] + 1);
  const layers = Math.max(0, ...rank) + 1;
  const width = Math.max(0, ...sizes.map((s) => s.width));
  const columnY = new Array<number>(layers).fill(0);
  const centers: Point[] = sizes.map((s, i) => {
    const y = columnY[rank[i]] + s.height / 2;
    columnY[rank[i]] += s.height + NODE_GAP;
    return { x: rank[i] * (width + LAYER_GAP) + width / 2, y };
  });
  const edges = g.edges.map((e) => {
    const [a, b] = [centers[e.from], centers[e.to]];
    if (!a || !b) return { kind: "unrouted" as const, points: [], label_anchor: null };
    return {
      kind: "direct" as const,
      points: [
        { x: a.x + sizes[e.from].width / 2, y: a.y },
        { x: b.x - sizes[e.to].width / 2, y: b.y },
      ],
      label_anchor: null,
    };
  });
  return {
    bounds: {
      min: { x: 0, y: 0 },
      max: { x: layers * (width + LAYER_GAP) - LAYER_GAP, y: Math.max(0, Math.max(...columnY) - NODE_GAP) },
    },
    nodes: centers.map((center, i) => ({ center, size: sizes[i], order: 0, rank: rank[i] })),
    edges,
    layer_count: layers,
    reversed: [],
    stats: { dummy_count: 0 },
  };
}
