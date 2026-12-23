import type { OCDeclareArc, OCDeclareArcInput } from "./index";

/** The arcs with their defaults filled in (see {@link OCDeclareArcInput}). Returns `arcs` itself if
 *  every arc is complete. */
export function normalizeOCDeclareArcs(arcs: readonly OCDeclareArcInput[]): OCDeclareArc[] {
  const complete = (a: OCDeclareArcInput): a is OCDeclareArc =>
    a.counts != null && a.label?.each != null && a.label.any != null && a.label.all != null;
  if (arcs.every(complete)) return arcs as OCDeclareArc[];
  return arcs.map((a) =>
    complete(a)
      ? a
      : {
          from: a.from,
          to: a.to,
          arc_type: a.arc_type,
          label: { each: a.label?.each ?? [], any: a.label?.any ?? [], all: a.label?.all ?? [] },
          counts: a.counts ?? [null, null],
        },
  );
}
