import type { OcelTypePairRelation, OcelTypeRelations, SlimLinkedOCELHandle } from "@r4pm/client";
import { OcelTypeGraphViewer, type OcelTypeGraphEdge, type OcelTypeGraphNode } from "@r4pm/components";
import { useMemo } from "react";
import { PiGraph } from "react-icons/pi";
import { backend } from "../backends";
import { defineVis } from "./define-vis";

const TYPE_RELATIONS = "app_bindings::get_ocel_type_relations" as const;
const MAX_QUALIFIERS_PER_PAIR = 8;

// An event type and an object type may share a name, so the node ids carry the kind.
const eventId = (name: string) => `event:${name}`;
const objectId = (name: string) => `object:${name}`;

type IdEdge = OcelTypeGraphEdge & { id: string };

function relationEdges(relations: OcelTypePairRelation[], kind: "e2o" | "o2o"): IdEdge[] {
  const edges: IdEdge[] = [];
  for (const r of relations) {
    const source = kind === "e2o" ? eventId(r.source_type) : objectId(r.source_type);
    const target = objectId(r.target_type);
    const pairId = `${source}->${target}`;
    for (const q of r.qualifiers) {
      edges.push({ id: `${pairId}:${q.qualifier}`, source, target, qualifier: q.qualifier });
    }
    if (r.other_qualifier_count > 0) {
      const omitted = r.distinct_qualifiers - r.qualifiers.length;
      edges.push({ id: `${pairId}:other`, source, target, qualifier: `+${omitted} more` });
    }
  }
  return edges;
}

export const vis = defineVis({
  type: "ocelTypeGraph",
  name: "OCEL Type Graph",
  description: "Object and event types of an OCEL and their relations.",
  category: "ocel",
  icon: PiGraph,
  supports: ["SlimLinkedOCEL"],
  keywords: ["summary", "types", "graph", "type", "relationships"],
  order: 13,
  source: {
    binding: "process_mining::ocel_type_stats",
    needs: "SlimLinkedOCEL",
    args: (ctx) => ({ ocel: ctx.datasetId as SlimLinkedOCELHandle }),
  },
  // Panel-only relation overlay (E2O/O2O edges); the pipeline viewer renders bare type nodes.
  extraProps: async (ctx) => ({
    relations: (await backend.callBinding(TYPE_RELATIONS, {
      ocel: ctx.datasetId as SlimLinkedOCELHandle,
      max_qualifiers_per_pair: MAX_QUALIFIERS_PER_PAIR,
    })) as OcelTypeRelations,
  }),
  // The counts come from hash maps, in an order that changes between engine runs; sorted, the
  // layout stays the same.
  transform: (data): { nodes: OcelTypeGraphNode[] } => ({
    nodes: [
      ...Object.keys(data.event_type_counts)
        .sort()
        .map((key) => ({
          id: eventId(key),
          count: data.event_type_counts[key],
          kind: "event" as const,
          label: key,
        })),
      ...Object.keys(data.object_type_counts)
        .sort()
        .map((key) => ({
          id: objectId(key),
          count: data.object_type_counts[key],
          kind: "object" as const,
          label: key,
        })),
    ],
  }),
  component: ({
    data,
    relations,
  }: {
    data: { nodes: OcelTypeGraphNode[] };
    relations?: OcelTypeRelations;
  }) => {
    const edges = useMemo(
      () =>
        relations
          ? [
              ...relationEdges(relations.e2o_type_relations, "e2o"),
              ...relationEdges(relations.o2o_type_relations, "o2o"),
            ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          : [],
      [relations],
    );
    return (
      <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%" }}>
        <OcelTypeGraphViewer nodes={data.nodes} edges={edges} />
      </div>
    );
  },
});
