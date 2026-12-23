import type { Dfg, OcDfg } from "../viz/types";

/** Activities with their counts, or only their names. */
export type DfgCounts = Record<string, number> | string[];

/** A directly-follows relation with its count, `[[from, to], count]`, or without, `[from, to]`. */
export type DfgRelationInput = [[string, string], number] | [string, string];

/**
 * A DFG as a host may have it: with or without counts, and with or without start and end
 * activities. {@link normalizeDfg} turns it into a {@link Dfg}. The viewers draw counts only if
 * every count is given; otherwise they draw names and arcs only.
 */
export interface DfgInput {
  /** Every activity, with its count or by name. Activities that only occur in a relation or as a
   *  start or end are added. */
  activities: DfgCounts;
  directly_follows_relations: DfgRelationInput[];
  /** Activities that start a case. Omit both start and end to draw no START/END terminals. */
  start_activities?: DfgCounts;
  /** Activities that end a case. */
  end_activities?: DfgCounts;
}

/** An OC-DFG as a host may have it: one {@link DfgInput} per object type. */
export interface OcDfgInput {
  object_type_to_dfg: Record<string, DfgInput>;
}

/** A normalized DFG. `counted` is false if any count was missing in the input; then every count
 *  in `dfg` is 0 and should not be shown. */
export interface NormalizedDfg {
  dfg: Dfg;
  counted: boolean;
}

/** A normalized OC-DFG. `counted` is true only if every object type's DFG had all its counts. */
export interface NormalizedOcDfg {
  ocdfg: OcDfg;
  counted: boolean;
}

const isNames = (c: DfgCounts | undefined): c is string[] => Array.isArray(c);
const namesOf = (c: DfgCounts | undefined): string[] => (c == null ? [] : isNames(c) ? c : Object.keys(c));
const hasCount = (r: DfgRelationInput): r is [[string, string], number] => Array.isArray(r[0]);
const endsOf = (r: DfgRelationInput): [string, string] =>
  hasCount(r) ? r[0] : [r[0] as string, r[1] as string];

/**
 * A {@link Dfg} from a {@link DfgInput}. Counts are kept only if all of them are given: activities
 * as a record, every relation with a count, and start and end activities (where given) as records.
 * Otherwise every count is 0 and `counted` is false. Activities that occur only in a relation or as
 * a start or end are added. Missing start and end activities stay empty: no terminals are inferred.
 */
export function normalizeDfg(input: Dfg | DfgInput): NormalizedDfg {
  const relations = input.directly_follows_relations ?? [];
  const known = new Set(namesOf(input.activities));
  let counted =
    !isNames(input.activities) &&
    !isNames(input.start_activities) &&
    !isNames(input.end_activities) &&
    relations.every(hasCount);
  const mentioned = [
    ...relations.flatMap(endsOf),
    ...namesOf(input.start_activities),
    ...namesOf(input.end_activities),
  ];
  if (mentioned.some((a) => !known.has(a))) counted = false;
  if (counted && input.start_activities && input.end_activities) {
    return { dfg: input as Dfg, counted };
  }
  const value = (c: DfgCounts | undefined, name: string) =>
    counted && c && !isNames(c) ? (c[name] ?? 0) : 0;
  const activities: Record<string, number> = {};
  for (const a of [...known, ...mentioned]) activities[a] = value(input.activities, a);
  const boundary = (c: DfgCounts | undefined) => Object.fromEntries(namesOf(c).map((a) => [a, value(c, a)]));
  return {
    dfg: {
      activities,
      directly_follows_relations: relations.map((r) => [endsOf(r), counted && hasCount(r) ? r[1] : 0]),
      start_activities: boundary(input.start_activities),
      end_activities: boundary(input.end_activities),
    },
    counted,
  };
}

/** An {@link OcDfg} from an {@link OcDfgInput}, each object type normalized by
 *  {@link normalizeDfg}. If any type misses a count, every type is treated as uncounted, so counts
 *  summed across types are never partial. */
export function normalizeOcDfg(input: OcDfg | OcDfgInput): NormalizedOcDfg {
  const entries = Object.entries(input.object_type_to_dfg).map(([t, d]) => [t, normalizeDfg(d)] as const);
  const counted = entries.every(([, n]) => n.counted);
  const same = counted && entries.every(([t, n]) => n.dfg === input.object_type_to_dfg[t]);
  if (same) return { ocdfg: input as OcDfg, counted };
  const object_type_to_dfg: Record<string, Dfg> = {};
  for (const [t, n] of entries) {
    object_type_to_dfg[t] = counted ? n.dfg : normalizeDfg(uncount(n.dfg)).dfg;
  }
  return { ocdfg: { object_type_to_dfg }, counted };
}

const uncount = (d: Dfg): DfgInput => ({
  activities: Object.keys(d.activities),
  directly_follows_relations: d.directly_follows_relations.map(([e]) => e),
  start_activities: Object.keys(d.start_activities),
  end_activities: Object.keys(d.end_activities),
});

/** Whether a DFG draws START/END terminals: it has a start or an end activity. */
export function dfgHasTerminals(dfg: Dfg): boolean {
  return Object.keys(dfg.start_activities).length > 0 || Object.keys(dfg.end_activities).length > 0;
}
