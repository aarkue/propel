import { describe, expect, test } from "vitest";
import type { Dfg, OcDfg } from "../viz";
import { connectedArcs, topArcs } from "./arc-filter";
import type { DfgArc } from "./util/dfg-model";
import { caseArcs, ocActivityCounts, ocArcs, selectArcs, sliderSteps } from "./viz-layout";

const dfgOf = (
  rels: [string, string, number][],
  start: Record<string, number> = {},
  end: Record<string, number> = {},
): Dfg => {
  const activities: Record<string, number> = {};
  for (const [a, b, c] of rels) {
    activities[a] = (activities[a] ?? 0) + c;
    activities[b] = activities[b] ?? 0;
  }
  return {
    activities,
    directly_follows_relations: rels.map(([a, b, c]) => [[a, b], c]),
    start_activities: start,
    end_activities: end,
  };
};

const names = (arcs: DfgArc[]) =>
  arcs.map((a) => {
    const arc = a.kind === "start" ? `>${a.to}` : `${a.from}->${a.kind === "end" ? "|" : a.to}`;
    return `${a.group ? `${a.group}:` : ""}${arc}`;
  });

const sorted = (arcs: DfgArc[]) => names(arcs).sort();

// Top 4: >a, a->b, b->c, d->| (c has no way out, d no way in).
const deadEnd = dfgOf(
  [
    ["a", "b", 10],
    ["b", "c", 9],
    ["c", "d", 3],
    ["b", "d", 2],
  ],
  { a: 10 },
  { d: 9 },
);

describe("connectedArcs", () => {
  test("gives a dead end its most frequent way out", () => {
    const arcs = caseArcs(deadEnd);
    expect(sorted(topArcs(arcs, 4, deadEnd.activities))).toEqual([">a", "a->b", "b->c", "d->|"]);
    const kept = names(connectedArcs(arcs, 4, deadEnd.activities));
    expect(kept).toContain("c->d");
    expect(kept).not.toContain("b->d");
  });

  test("gives an activity not reachable from start its most frequent way in", () => {
    const dfg = dfgOf(
      [
        ["a", "b", 10],
        ["x", "b", 8],
        ["a", "x", 1],
        ["b", "y", 1],
      ],
      { a: 10 },
      { b: 18 },
    );
    const arcs = caseArcs(dfg);
    expect(names(topArcs(arcs, 4, dfg.activities))).toContain("x->b");
    const kept = names(connectedArcs(arcs, 4, dfg.activities));
    expect(kept).toContain("a->x");
    expect(kept).not.toContain("b->y");
  });

  test("repairs only the activity whose way in is missing", () => {
    const dfg = dfgOf(
      [
        ["a", "b", 10],
        ["x", "y", 9],
        ["y", "b", 9],
        ["a", "x", 1],
        ["a", "y", 1],
      ],
      { a: 10 },
      { b: 10 },
    );
    const arcs = caseArcs(dfg);
    const kept = names(connectedArcs(arcs, 5, dfg.activities));
    expect(kept).toContain("a->x");
    expect(kept).not.toContain("a->y");
  });

  test("repairs an unreachable cycle through its next most frequent way in", () => {
    const dfg = dfgOf(
      [
        ["p", "q", 9],
        ["q", "p", 9],
        ["a", "p", 1],
      ],
      { a: 1 },
      { a: 1 },
    );
    const arcs = caseArcs(dfg);
    expect(sorted(topArcs(arcs, 2, dfg.activities))).toEqual(["p->q", "q->p"]);
    expect(sorted(connectedArcs(arcs, 2, dfg.activities))).toEqual([">a", "a->p", "a->|", "p->q", "q->p"]);
  });

  test("opens a way to the end for a kept cycle whose exit is cut", () => {
    const dfg = dfgOf(
      [
        ["a", "b", 10],
        ["b", "a", 9],
        ["b", "c", 1],
      ],
      { a: 10 },
      { c: 1 },
    );
    const arcs = caseArcs(dfg);
    expect(sorted(topArcs(arcs, 3, dfg.activities))).toEqual([">a", "a->b", "b->a"]);
    expect(sorted(connectedArcs(arcs, 3, dfg.activities))).toEqual([">a", "a->b", "b->a", "b->c", "c->|"]);
  });

  test("skips the repairs a group without start or end arcs cannot make", () => {
    const dfg = dfgOf([
      ["a", "b", 5],
      ["b", "c", 4],
      ["c", "a", 1],
    ]);
    const arcs = caseArcs(dfg);
    expect(connectedArcs(arcs, 1, dfg.activities)).toEqual(topArcs(arcs, 1, dfg.activities));
  });

  test("leaves true sinks and sources as they are", () => {
    const dfg = dfgOf(
      [
        ["a", "b", 10],
        ["a", "sink", 5],
        ["source", "b", 5],
      ],
      { a: 10 },
      { b: 15 },
    );
    const arcs = caseArcs(dfg);
    expect(connectedArcs(arcs, arcs.length, dfg.activities)).toEqual(
      topArcs(arcs, arcs.length, dfg.activities),
    );
    expect(connectedArcs(arcs, arcs.length, dfg.activities)).toHaveLength(arcs.length);
  });

  test("breaks ties by key, the same way every time", () => {
    const dfg = dfgOf(
      [
        ["a", "b", 5],
        ["b", "y", 2],
        ["b", "x", 2],
        ["x", "z", 2],
        ["y", "z", 2],
      ],
      { a: 5 },
      { z: 4 },
    );
    const arcs = caseArcs(dfg);
    const kept = names(connectedArcs(arcs, 2, dfg.activities));
    expect(kept).toContain("b->x");
    expect(kept).not.toContain("b->y");
    expect(names(connectedArcs([...arcs].reverse(), 2, dfg.activities))).toEqual(kept);
  });

  test("repairs each object type of an OC-DFG on its own", () => {
    const ocdfg: OcDfg = {
      object_type_to_dfg: { order: deadEnd, item: dfgOf([["p", "q", 3]], { p: 3 }, { q: 3 }) },
    };
    const types = ["item", "order"];
    const arcs = ocArcs(ocdfg, types);
    const kept = names(connectedArcs(arcs, 4, ocActivityCounts(ocdfg, types)));
    expect(kept).toContain("order:c->d");
    expect(kept.filter((k) => k.startsWith("item:")).sort()).toEqual(["item:>p", "item:p->q", "item:q->|"]);
  });

  test("adds nothing to its own result", () => {
    const arcs = caseArcs(deadEnd);
    const once = connectedArcs(arcs, 4, deadEnd.activities);
    expect(connectedArcs(once, once.length, deadEnd.activities)).toEqual(once);
    expect(connectedArcs(arcs, 4, deadEnd.activities)).toEqual(once);
  });

  test("feeds the coverage of selectArcs", () => {
    const arcs = caseArcs(deadEnd);
    const top = selectArcs(arcs, 4, deadEnd.activities);
    const connected = selectArcs(arcs, 4, deadEnd.activities, connectedArcs);
    expect(top.coverage.edges.shown).toBe(4);
    expect(connected.coverage.edges.shown).toBe(connected.kept.length);
    expect(connected.kept.length).toBeGreaterThan(4);
    expect(connected.coverage.activities.shown).toBe(4);
  });
});

describe("sliderSteps", () => {
  test("skips slider values at which connected shows nothing new", () => {
    const arcs = caseArcs(deadEnd);
    const steps = sliderSteps(arcs, deadEnd.activities, connectedArcs);
    for (let i = 1; i < steps.length; i++) {
      const before = sorted(connectedArcs(arcs, steps[i - 1], deadEnd.activities));
      expect(sorted(connectedArcs(arcs, steps[i], deadEnd.activities))).not.toEqual(before);
    }
    expect(steps.length).toBeLessThan(arcs.length + 1);
    expect(sliderSteps(arcs, deadEnd.activities, topArcs)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});
