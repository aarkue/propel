import { describe, expect, test } from "vitest";
import type { Dfg } from "../viz";
import { wasmViz } from "../viz/wasm";
import { compareDfgs } from "./compare";
import { type DfgInput, normalizeDfg, normalizeOcDfg } from "./normalize";
import {
  arcLooks,
  availableMetrics,
  caseArcs,
  columnLayout,
  type DfgSource,
  dfgBuildOptions,
  layoutDfg,
  ocArcs,
  selectArcs,
  shownModel,
  sourceCounter,
  sourceHasTerminals,
} from "./viz-layout";

const counted: Dfg = {
  activities: { a: 3, b: 2, c: 1 },
  directly_follows_relations: [
    [["a", "b"], 2],
    [["b", "c"], 1],
  ],
  start_activities: { a: 3 },
  end_activities: { b: 1, c: 1 },
};

describe("normalizeDfg", () => {
  test("a complete rust4pm DFG is kept as is, counted", () => {
    const n = normalizeDfg(counted);
    expect(n.counted).toBe(true);
    expect(n.dfg).toBe(counted);
  });

  test("names only: every count 0, uncounted, missing activities added", () => {
    const n = normalizeDfg({
      activities: ["a", "x"],
      directly_follows_relations: [
        ["a", "b"],
        ["b", "c"],
      ],
      start_activities: ["a"],
      end_activities: ["c"],
    });
    expect(n.counted).toBe(false);
    expect(n.dfg).toEqual({
      activities: { a: 0, x: 0, b: 0, c: 0 },
      directly_follows_relations: [
        [["a", "b"], 0],
        [["b", "c"], 0],
      ],
      start_activities: { a: 0 },
      end_activities: { c: 0 },
    });
  });

  test("mixed input: one missing count makes the whole DFG uncounted", () => {
    const input: DfgInput = {
      activities: { a: 3, b: 2 },
      directly_follows_relations: [
        [["a", "b"], 2],
        ["b", "a"],
      ],
      start_activities: { a: 3 },
      end_activities: { b: 2 },
    };
    const n = normalizeDfg(input);
    expect(n.counted).toBe(false);
    expect(n.dfg.activities).toEqual({ a: 0, b: 0 });
    expect(n.dfg.directly_follows_relations).toEqual([
      [["a", "b"], 0],
      [["b", "a"], 0],
    ]);
    expect(
      normalizeDfg({ ...input, directly_follows_relations: [[["a", "b"], 2]], end_activities: ["b"] })
        .counted,
    ).toBe(false);
    expect(
      normalizeDfg({ ...input, activities: { a: 3 }, directly_follows_relations: [[["a", "b"], 2]] }).counted,
    ).toBe(false);
  });

  test("missing start and end: counted if the rest is, and no terminals", () => {
    const n = normalizeDfg({ activities: { a: 1, b: 1 }, directly_follows_relations: [[["a", "b"], 1]] });
    expect(n.counted).toBe(true);
    expect(n.dfg.start_activities).toEqual({});
    expect(n.dfg.end_activities).toEqual({});
    expect(sourceHasTerminals({ kind: "dfg", data: n.dfg })).toBe(false);
    expect(sourceHasTerminals({ kind: "dfg", data: counted })).toBe(true);
  });

  test("an OC-DFG is uncounted if any object type misses a count", () => {
    const n = normalizeOcDfg({
      object_type_to_dfg: {
        order: counted,
        item: { activities: ["p", "q"], directly_follows_relations: [["p", "q"]] },
      },
    });
    expect(n.counted).toBe(false);
    expect(n.ocdfg.object_type_to_dfg.order.activities).toEqual({ a: 0, b: 0, c: 0 });
    expect(n.ocdfg.object_type_to_dfg.item.start_activities).toEqual({});
    const full = { object_type_to_dfg: { order: counted } };
    expect(normalizeOcDfg(full).ocdfg).toBe(full);
  });
});

describe("drawing a DFG without counts", () => {
  const { dfg } = normalizeDfg({
    activities: ["a", "b", "c", "alone"],
    directly_follows_relations: [
      ["a", "b"],
      ["b", "c"],
    ],
  });
  const source: DfgSource = { kind: "dfg", data: dfg };
  const arcs = caseArcs(dfg);
  const kept = selectArcs(arcs, Number.MAX_SAFE_INTEGER, dfg.activities).kept;
  const shown = shownModel(source, kept, kept.length >= arcs.length);
  const looks = arcLooks(kept, "count", sourceCounter(arcs, dfg.activities), { counted: false });
  const options = dfgBuildOptions(shown, kept, looks, dfg.activities, {
    direction: "TB",
    counts: false,
    terminals: false,
  });

  test("no labels, one width, no frequency metric, and isolated activities kept", () => {
    expect(kept).toHaveLength(2);
    expect([...looks.values()]).toEqual([
      { label: "", width: 1.5 },
      { label: "", width: 1.5 },
    ]);
    expect(availableMetrics(arcs, false)).toEqual([]);
    if (shown.kind !== "dfg") throw new Error("dfg expected");
    expect(Object.keys(shown.data.activities).sort()).toEqual(["a", "alone", "b", "c"]);
    expect(options.terminals).toBe(false);
    const nodes = (options.annotations as { nodes: [unknown, { label: string }][] }).nodes;
    expect(nodes.every(([, n]) => n.label === "")).toBe(true);
  });

  test("rust4pm lays out the isolated activity and draws no terminals", async () => {
    const laid = await layoutDfg(wasmViz, shown, options, kept);
    expect(laid.nodes.map((n) => n.id).sort()).toEqual(["act:a", "act:alone", "act:b", "act:c"]);
    expect(laid.edges).toHaveLength(2);
    expect(laid.layout.nodes).toHaveLength(4);
  });

  test("the fallback column keeps the isolated activity", () => {
    const laid = columnLayout(kept, ["alone"]);
    expect(laid.nodes.map((n) => n.id)).toContain("act:alone");
    expect(laid.layout.nodes).toHaveLength(laid.nodes.length);
  });

  test("an OC-DFG type without arcs keeps its activities when every arc is shown", () => {
    const { ocdfg } = normalizeOcDfg({
      object_type_to_dfg: {
        order: { activities: ["a", "b"], directly_follows_relations: [["a", "b"]] },
        item: { activities: ["solo"], directly_follows_relations: [] },
      },
    });
    const types = ["item", "order"];
    const ocSource: DfgSource = { kind: "ocdfg", data: ocdfg, types };
    const all = ocArcs(ocdfg, types);
    const ocShown = shownModel(ocSource, all, true);
    if (ocShown.kind !== "ocdfg") throw new Error("ocdfg expected");
    expect(ocShown.types).toEqual(["item", "order"]);
    expect(Object.keys(ocShown.data.object_type_to_dfg.item.activities)).toEqual(["solo"]);
    const partial = shownModel(ocSource, all);
    expect(partial.kind === "ocdfg" && partial.types).toEqual(["order"]);
  });
});

describe("terminals through rust4pm", () => {
  const laidOut = async (source: DfgSource) => {
    const arcs = source.kind === "dfg" ? caseArcs(source.data) : ocArcs(source.data, source.types);
    const counts = source.kind === "dfg" ? source.data.activities : {};
    const shown = shownModel(source, arcs, true);
    const looks = arcLooks(arcs, "count", sourceCounter(arcs, counts), { counted: false });
    const options = dfgBuildOptions(shown, arcs, looks, counts, {
      direction: "TB",
      counts: false,
      terminals: sourceHasTerminals(source),
    });
    return layoutDfg(wasmViz, shown, options, arcs);
  };

  test("names-only start and end activities come back as terminal arcs", async () => {
    const { dfg } = normalizeDfg({
      activities: ["a", "b"],
      directly_follows_relations: [["a", "b"]],
      start_activities: ["a"],
      end_activities: ["b"],
    });
    const laid = await laidOut({ kind: "dfg", data: dfg });
    expect(laid.nodes.map((n) => n.id).sort()).toEqual(["act:a", "act:b", "end", "start"]);
    expect(laid.edges.map((e) => `${e.source}>${e.target}`).sort()).toEqual([
      "act:a>act:b",
      "act:b>end",
      "start>act:a",
    ]);
  });

  // rust4pm's `terminals` option is one flag for all object types, so a type without start or end
  // activities still gets its (unconnected) START and END boxes when another type has them.
  test("an OC-DFG with terminals for one type only draws terminals for every type", async () => {
    const { ocdfg } = normalizeOcDfg({
      object_type_to_dfg: {
        order: {
          activities: ["a", "b"],
          directly_follows_relations: [["a", "b"]],
          start_activities: ["a"],
          end_activities: ["b"],
        },
        item: { activities: ["p", "q"], directly_follows_relations: [["p", "q"]] },
      },
    });
    const laid = await laidOut({ kind: "ocdfg", data: ocdfg, types: ["item", "order"] });
    const terminals = laid.nodes.filter((n) => n.kind !== "activity").map((n) => n.id);
    expect(terminals.sort()).toEqual(["end:item", "end:order", "start:item", "start:order"]);
    expect(laid.edges.some((e) => e.source === "start:item" || e.target === "end:item")).toBe(false);
  });
});

describe("available metrics", () => {
  test("a performance metric is offered only if some arc has a value for it", () => {
    const arcs = caseArcs(counted, { arcs: [{ source: "a", target: "b", mean_ms: 5 }] });
    expect(availableMetrics(arcs)).toEqual(["count", "pct_source", "mean"]);
    expect(availableMetrics(caseArcs(counted))).toEqual(["count", "pct_source"]);
  });
});

describe("compareDfgs", () => {
  test("counted DFGs with starts compare per case", () => {
    const b: Dfg = {
      activities: { a: 1, c: 1 },
      directly_follows_relations: [[["a", "c"], 1]],
      start_activities: { a: 1 },
      end_activities: { c: 1 },
    };
    const c = compareDfgs(counted, b, { a: "2023", b: "2024" });
    expect([c.a_cases, c.b_cases]).toEqual([3, 1]);
    expect(c.a_label).toBe("2023");
    expect(c.activities).toEqual([
      { activity: "a", a: 3, b: 1 },
      { activity: "b", a: 2, b: 0 },
      { activity: "c", a: 1, b: 1 },
    ]);
    expect(c.arcs).toContainEqual({ kind: "follows", from: "a", to: "c", a: 0, b: 1 });
    expect(c.arcs).toContainEqual({ kind: "start", from: "", to: "a", a: 3, b: 1 });
    expect(c.arcs).toContainEqual({ kind: "end", from: "b", to: "", a: 1, b: 0 });
  });

  test("names only: presence counts 1 and no cases", () => {
    const c = compareDfgs(
      { activities: ["a", "b"], directly_follows_relations: [["a", "b"]] },
      { activities: ["a"], directly_follows_relations: [["a", "a"]] },
      { a: "A", b: "B" },
    );
    expect(c.a_cases).toBeUndefined();
    expect(c.arcs).toEqual([
      { kind: "follows", from: "a", to: "a", a: 0, b: 1 },
      { kind: "follows", from: "a", to: "b", a: 1, b: 0 },
    ]);
  });
});
