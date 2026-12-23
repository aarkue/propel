import { DFG_END_ID, DFG_START_ID, type DfgArc } from "./util/dfg-model";

/**
 * Picks the arcs a DFG view draws, given every arc of the source (an OC-DFG's grouped by object
 * type in `arc.group`), the edge slider's value `n` (arcs per group) and how often each activity
 * occurred. The edge counts and coverage are computed from what it returns.
 */
export type ArcFilter = (arcs: DfgArc[], n: number, activityCounts: Record<string, number>) => DfgArc[];

const byRank = (x: DfgArc, y: DfgArc) => y.count - x.count || x.key.localeCompare(y.key);

/** The arcs of each group, most frequent first (ties by key), groups in first-seen order. */
export function rankedGroups(arcs: DfgArc[]): DfgArc[][] {
  const byGroup = new Map<string, DfgArc[]>();
  for (const a of arcs) {
    const list = byGroup.get(a.group ?? "") ?? [];
    list.push(a);
    byGroup.set(a.group ?? "", list);
  }
  const groups = [...byGroup.values()];
  for (const list of groups) list.sort(byRank);
  return groups;
}

/** The `n` most frequent arcs of each group (ties by key). */
export const topArcs: ArcFilter = (arcs, n) => rankedGroups(arcs).flatMap((list) => list.slice(0, n));

const isTerminal = (id: string) => id === DFG_START_ID || id === DFG_END_ID;

/**
 * {@link topArcs}, then repaired per group until nothing changes, so every shown activity lies on a
 * path from the start to the end: a shown activity that cannot reach the end over the kept arcs
 * gets its most frequent outgoing arc that is not kept yet, and one not reachable from the start
 * its most frequent incoming one. Activities that cannot reach the end (or be reached from the
 * start) in the full data are left as they are, and so are groups without end (or start) arcs.
 * Self-loops repair nothing and are not added.
 */
export const connectedArcs: ArcFilter = (arcs, n) => rankedGroups(arcs).flatMap((list) => repair(list, n));

function repair(ranked: DfgArc[], n: number): DfgArc[] {
  const kept = new Set(ranked.slice(0, n));
  if (kept.size === 0) return [];
  const all = new Set(ranked);
  const forward = (a: DfgArc) => [a.from, a.to] as const;
  const backward = (a: DfgArc) => [a.to, a.from] as const;
  const sides = [
    { root: DFG_START_ID, edge: forward, ways: waysOf(ranked, (a) => a.to) },
    { root: DFG_END_ID, edge: backward, ways: waysOf(ranked, (a) => a.from) },
  ].filter((side) => ranked.some((a) => a.from === side.root || a.to === side.root));
  const possible = sides.map((side) => reach(all, side.root, side.edge));
  let changed = true;
  while (changed) {
    changed = false;
    const shown = new Set<string>();
    for (const a of kept) for (const id of [a.from, a.to]) if (!isTerminal(id)) shown.add(id);
    const acts = [...shown].sort();
    sides.forEach((side, i) => {
      if (changed) return;
      const reached = reach(kept, side.root, side.edge);
      const cut = acts.filter((act) => !reached.has(act) && possible[i].has(act));
      for (const act of cut) {
        const best = side.ways.get(act)?.[0];
        if (!best || kept.has(best)) continue;
        kept.add(best);
        changed = true;
      }
      // Only a part cut off as a whole (e.g., a cycle) keeps its best ways: open the next one.
      if (changed) return;
      for (const act of cut) {
        const add = (side.ways.get(act) ?? []).find((a) => !kept.has(a));
        if (!add) continue;
        kept.add(add);
        changed = true;
        return;
      }
    });
  }
  return ranked.filter((a) => kept.has(a));
}

/** Each activity's arcs toward a root, keyed by `at` (the activity's end of the arc), most frequent first. */
function waysOf(ranked: DfgArc[], at: (a: DfgArc) => string): Map<string, DfgArc[]> {
  const ways = new Map<string, DfgArc[]>();
  for (const a of ranked) {
    if (a.from === a.to) continue;
    const id = at(a);
    if (!ways.has(id)) ways.set(id, []);
    ways.get(id)?.push(a);
  }
  return ways;
}

/** The nodes reachable from `root` over `arcs`, read in the direction `edge` gives. */
function reach(arcs: Set<DfgArc>, root: string, edge: (a: DfgArc) => readonly [string, string]): Set<string> {
  const next = new Map<string, string[]>();
  for (const a of arcs) {
    const [from, to] = edge(a);
    if (!next.has(from)) next.set(from, []);
    next.get(from)?.push(to);
  }
  const seen = new Set<string>([root]);
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    for (const to of next.get(id) ?? []) {
      if (seen.has(to)) continue;
      seen.add(to);
      stack.push(to);
    }
  }
  return seen;
}
