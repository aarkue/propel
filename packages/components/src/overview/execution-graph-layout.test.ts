import { describe, expect, test } from "vitest";
import { layoutGraph } from "../viz";
import { wasmViz } from "../viz/wasm";
import { executionGraphColumns, executionGraphRequest } from "./execution-graph-layout";

// The engine test's execution of order o1: four events, five lifecycle edges.
const graph = {
  events: [{ activity: "place" }, { activity: "pick item" }, { activity: "pick item" }, { activity: "ship" }],
  edges: [
    { from: 0, to: 1, objects: ["i1"] },
    { from: 0, to: 2, objects: ["i2"] },
    { from: 0, to: 3, objects: ["o1"] },
    { from: 1, to: 3, objects: ["i1"] },
    { from: 2, to: 3, objects: ["i2"] },
  ],
};

describe("execution graph layout", () => {
  test("the engine's request: boxes sized by characters, weighted edges, left to right", async () => {
    const request = executionGraphRequest(graph);
    expect(request.graph.nodes[0].size).toEqual({ width: 96, height: 44 });
    expect(request.graph.edges[2]).toEqual({ source: 0, target: 3, weight: 1 });
    const layout = await layoutGraph(wasmViz, request);
    expect(layout.nodes).toHaveLength(4);
    expect(layout.edges).toHaveLength(5);
    const x = layout.nodes.map((n) => n.center.x);
    expect(x[0]).toBeLessThan(x[1]);
    expect(x[1]).toBeLessThan(x[3]);
    for (const e of layout.edges) expect(e.points.length).toBeGreaterThanOrEqual(2);
  });

  test("the fallback columns follow the longest path", () => {
    const layout = executionGraphColumns(graph);
    expect(layout.nodes).toHaveLength(4);
    expect(layout.edges).toHaveLength(5);
    expect(layout.nodes.map((n) => n.rank)).toEqual([0, 1, 1, 2]);
    expect(layout.nodes[1].center.x).toBe(layout.nodes[2].center.x);
    expect(layout.nodes[1].center.y).not.toBe(layout.nodes[2].center.y);
  });
});
