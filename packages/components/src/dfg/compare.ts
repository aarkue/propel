import type { Dfg } from "../viz/types";
import { type DfgInput, normalizeDfg } from "./normalize";

/** One arc of a {@link DfgComparison} with its occurrences on both sides. */
export interface ComparedArc {
  /** `"follows"`: `from` directly followed by `to`. `"start"`: a case starts with `to`; `from`
   *  must be `""`. `"end"`: a case ends with `from`; `to` must be `""`. */
  kind: "follows" | "start" | "end";
  from: string;
  to: string;
  /** Occurrences in A. */
  a: number;
  /** Occurrences in B. */
  b: number;
}

/** Two DFGs (logs or periods) to compare, as counts per side. */
export interface DfgComparison {
  /** Name of side A, shown in the legend. */
  a_label: string;
  /** Name of side B, shown in the legend. */
  b_label: string;
  /** Cases in A. With both `a_cases` and `b_cases`, arcs compare by occurrences per case, so logs
   *  of different size compare fairly; without them, by raw occurrences. */
  a_cases?: number;
  /** Cases in B. */
  b_cases?: number;
  /** The case start that separates the periods, when comparing periods. */
  split_ms?: number | null;
  /** Occurrences of each activity in A and in B. */
  activities: { activity: string; a: number; b: number }[];
  arcs: ComparedArc[];
}

/**
 * A {@link DfgComparison} of two DFGs. The cases of a side are the sum of its start activity counts,
 * so a comparison of counted DFGs with start activities is per case; otherwise it compares raw
 * occurrences. A DFG without counts (see {@link normalizeDfg}) counts each activity and arc it has
 * as 1, so the comparison shows which arcs are new, gone or in both.
 */
export function compareDfgs(
  a: Dfg | DfgInput,
  b: Dfg | DfgInput,
  labels: { a: string; b: string },
): DfgComparison {
  const [na, nb] = [normalizeDfg(a), normalizeDfg(b)];
  const count = (counted: boolean, n: number) => (counted ? n : 1);
  const activities = new Map<string, { a: number; b: number }>();
  const arcs = new Map<string, ComparedArc>();
  const arc = (kind: ComparedArc["kind"], from: string, to: string) => {
    const id = `${kind}\u0000${from}\u0000${to}`;
    const c = arcs.get(id) ?? { kind, from, to, a: 0, b: 0 };
    arcs.set(id, c);
    return c;
  };
  const add = ({ dfg, counted }: { dfg: Dfg; counted: boolean }, side: "a" | "b") => {
    for (const [act, n] of Object.entries(dfg.activities)) {
      const e = activities.get(act) ?? { a: 0, b: 0 };
      e[side] = count(counted, n);
      activities.set(act, e);
    }
    for (const [[from, to], n] of dfg.directly_follows_relations)
      arc("follows", from, to)[side] = count(counted, n);
    for (const [to, n] of Object.entries(dfg.start_activities))
      arc("start", "", to)[side] = count(counted, n);
    for (const [from, n] of Object.entries(dfg.end_activities))
      arc("end", from, "")[side] = count(counted, n);
  };
  add(na, "a");
  add(nb, "b");
  const cases = ({ dfg, counted }: { dfg: Dfg; counted: boolean }) => {
    const starts = Object.values(dfg.start_activities);
    return counted && starts.length > 0 ? starts.reduce((s, n) => s + n, 0) : undefined;
  };
  const [aCases, bCases] = [cases(na), cases(nb)];
  const order = { follows: 0, start: 1, end: 2 };
  return {
    a_label: labels.a,
    b_label: labels.b,
    ...(aCases !== undefined && bCases !== undefined ? { a_cases: aCases, b_cases: bCases } : {}),
    activities: [...activities.entries()]
      .map(([activity, c]) => ({ activity, ...c }))
      .sort((x, y) => x.activity.localeCompare(y.activity)),
    arcs: [...arcs.values()].sort(
      (x, y) => order[x.kind] - order[y.kind] || x.from.localeCompare(y.from) || x.to.localeCompare(y.to),
    ),
  };
}
