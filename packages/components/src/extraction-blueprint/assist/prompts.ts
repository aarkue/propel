// The prompts of the assistant, adapted from the evaluation of "Reading operational databases as
// OCED" (eval/generation/prompt/) to several sources.
import type { Blueprint, ExtractionCatalog, TablePreview } from "../types";

const INTRO = `You write a data extraction. It reads the tables of one or more data sources (databases or files) and produces object-centric event data in the OCEL 2.0 format. You write it as an OCED Blueprint, a JSON document described below.`;

const RULES = `# Rules

1. Use only the sources, tables and columns listed. Do not invent values.
2. Decide which object types, event types and relations a process analyst would want from this data. Leave out tables that hold configuration, permissions, menus or user interface state.
3. An event exists only for a row whose time has a value.
4. Every relation connects an event and an object, or two objects, that exist in the output.
5. Each event, object and relation occurs once. A relation is identified by its two ends and its qualifier.
6. Object attributes are static values. Each object has one value per attribute.
7. Give every mapping a short label.`;

const FORMAT = `# Output: an OCED Blueprint

Answer with one JSON document and nothing else, no explanation and no code fence. The document is a graph of nodes that produce rows, and mappings that turn each row into events, objects and relations.

## Top level

{"version": 1, "id_rendering": "raw", "on_missing_endpoint": "drop", "on_duplicate_object": "first-wins", "nodes": [...], "mappings": [...]}

Keep these four settings unless the analyst asks otherwise. With them, a relation whose event or object does not exist is left out, and an object id produced twice keeps its first values.

## Nodes

Each node is {"id": "<node id>", "op": <operation>}. Operations:

- Read a table: {"type": "source", "source_id": "<source id>", "table": "<table name>"}, with a source id and table as listed.
- Keep some rows: {"type": "filter", "input": "<node id>", "condition": <condition>}.
- Inner join: {"type": "join", "left": "<node id>", "right": "<node id>", "on": [["<left column>", "<right column>"], ...]}. The result has every left column under its own name. A right column keeps its name unless the left side has one with the same name; then it is called right_<name>. Values join only if they are of the same kind: the text '1' does not join the number 1.
- Concatenate: {"type": "union", "inputs": ["<node id>", ...]}. Columns are matched by name; a column an input lacks is NULL.

There is nothing else: no SQL, no aggregation, no arithmetic, no outer join.

## Values

Ids, types and qualifiers are value expressions:

- {"type": "column", "column": "<column>"}
- {"type": "constant", "value": "<text>"}
- {"type": "template", "template": "po-{po_id}"}, where each {name} is a column of the node's rows.
- {"type": "coalesce", "parts": [<value>, ...]}, the first part that has a value.

If a column used in a value is NULL, the value is absent and the mapping produces nothing from that row. A timestamp column cannot be part of an id, and a decimal number only if it is a whole number.

## Conditions

Used by filter nodes and by the optional "when" of a mapping:

- {"type": "compare", "left": <operand>, "op": "eq" | "ne" | "lt" | "le" | "gt" | "ge", "right": <operand>}, where an operand is {"type": "column", "column": "<column>"} or {"type": "literal", "value": <string, number or boolean>}. A comparison with NULL is false.
- {"type": "is-null", "column": "<column>"} and {"type": "is-empty", "column": "<column>"}, which also holds for empty text.
- {"type": "in", "column": "<column>", "values": [<literal>, ...]}
- {"type": "matches", "column": "<column>", "regex": "<regular expression>"}
- {"type": "and", "conditions": [...]}, {"type": "or", "conditions": [...]}, {"type": "not", "condition": <condition>}

## Timestamps

{"type": "value", "source": <value>} reads a date or a date and time. An optional "format" says how the text is read: {"type": "auto"}, {"type": "format-string", "format": "<chrono format>"}, {"type": "unix-seconds"} or {"type": "unix-millis"}. Without "format", it is detected.

If the date and the time of day are in two columns, use {"type": "components", "date": {"source": <value>}, "time": {"source": <value>}}.

## Mappings

Each mapping reads the rows of one node:

{"type": "single", "node": "<node id>", "label": "<short name>", "when": <optional condition>, "target": <target>}

Targets:

- Object: {"type": "object", "object_type": <value>, "id": <value>, "attributes": [{"source_column": "<column>", "name": "<attribute name>"}, ...]}
- Event: {"type": "event", "event_type": <value>, "id": <value>, "timestamp": <timestamp>, "attributes": [...], "objects": [{"object": {"id": <value>}, "qualifier": <value>}, ...]}. Always give an id. Rows with the same event id produce one event.
- Event-to-object relation: {"type": "e2o", "event": {"id": <value>}, "object": {"id": <value>}, "qualifier": <value>}
- Object-to-object relation: {"type": "o2o", "source": {"id": <value>}, "target": {"id": <value>}, "qualifier": <value>}

An object reference {"id": <value>} may add "split": {"kind": {"type": "delimiter", "delimiter": ","}, "trim": true} when one cell holds several ids. Each part then gives one relation.`;

const EXAMPLE_CATALOG: ExtractionCatalog = {
  domains: {},
  tables: {
    db: Object.fromEntries(
      (
        [
          ["supplier", ["supplier_id INTEGER", "name TEXT"]],
          ["item", ["item_id INTEGER", "name TEXT"]],
          [
            "purchase_order",
            ["po_id INTEGER", "supplier_id INTEGER", "created_at TIMESTAMP", "approved_at TIMESTAMP", "status TEXT"],
          ],
          ["po_line", ["po_id INTEGER", "line_no INTEGER", "item_id INTEGER", "qty INTEGER"]],
          ["goods_receipt", ["gr_id INTEGER", "po_id INTEGER", "received_on DATETIME"]],
        ] as const
      ).map(([name, cols]) => [
        name,
        {
          name,
          columns: Object.fromEntries(
            cols.map((c) => {
              const [col, col_type] = c.split(" ");
              return [col, { name: col, col_type, nullable: true }];
            }),
          ),
        },
      ]),
    ),
  },
};

const t = (id: string, table: string) => ({ id, op: { type: "source", source_id: "db", table } });
const c = (value: string) => ({ type: "constant", value });
const tpl = (template: string) => ({ type: "template", template });
const ref = (template: string) => ({ id: tpl(template) });
const EXAMPLE_BLUEPRINT = {
  version: 1,
  id_rendering: "raw",
  on_missing_endpoint: "drop",
  on_duplicate_object: "first-wins",
  nodes: [
    t("po", "purchase_order"),
    t("line", "po_line"),
    t("item", "item"),
    t("supplier", "supplier"),
    t("gr", "goods_receipt"),
    { id: "gr_po", op: { type: "join", left: "gr", right: "po", on: [["po_id", "po_id"]] } },
  ],
  mappings: [
    { type: "single", node: "supplier", label: "Supplier objects", target: { type: "object", object_type: c("Supplier"), id: tpl("sup-{supplier_id}"), attributes: [{ source_column: "name", name: "name" }] } },
    { type: "single", node: "item", label: "Item objects", target: { type: "object", object_type: c("Item"), id: tpl("item-{item_id}"), attributes: [{ source_column: "name", name: "name" }] } },
    { type: "single", node: "po", label: "Purchase order objects", target: { type: "object", object_type: c("PurchaseOrder"), id: tpl("po-{po_id}"), attributes: [{ source_column: "status", name: "status" }] } },
    { type: "single", node: "line", label: "Order line objects", target: { type: "object", object_type: c("OrderLine"), id: tpl("pol-{po_id}-{line_no}"), attributes: [{ source_column: "qty", name: "quantity" }] } },
    { type: "single", node: "line", label: "Line belongs to order", target: { type: "o2o", source: ref("pol-{po_id}-{line_no}"), target: ref("po-{po_id}"), qualifier: c("part of") } },
    { type: "single", node: "line", label: "Line orders item", target: { type: "o2o", source: ref("pol-{po_id}-{line_no}"), target: ref("item-{item_id}"), qualifier: c("item") } },
    { type: "single", node: "po", label: "Order has supplier", target: { type: "o2o", source: ref("po-{po_id}"), target: ref("sup-{supplier_id}"), qualifier: c("supplier") } },
    { type: "single", node: "po", label: "Create Purchase Order", target: { type: "event", event_type: c("Create Purchase Order"), id: tpl("po-created-{po_id}"), timestamp: { type: "value", source: { type: "column", column: "created_at" } }, objects: [{ object: ref("po-{po_id}"), qualifier: c("order") }, { object: ref("sup-{supplier_id}"), qualifier: c("supplier") }] } },
    { type: "single", node: "line", label: "Create Purchase Order involves its lines", target: { type: "e2o", event: ref("po-created-{po_id}"), object: ref("pol-{po_id}-{line_no}"), qualifier: c("line") } },
    { type: "single", node: "po", label: "Approve Purchase Order", target: { type: "event", event_type: c("Approve Purchase Order"), id: tpl("po-approved-{po_id}"), timestamp: { type: "value", source: { type: "column", column: "approved_at" } }, objects: [{ object: ref("po-{po_id}"), qualifier: c("order") }] } },
    { type: "single", node: "gr", label: "Receive Goods", target: { type: "event", event_type: c("Receive Goods"), id: tpl("gr-{gr_id}"), timestamp: { type: "value", source: { type: "column", column: "received_on" } }, objects: [{ object: ref("po-{po_id}"), qualifier: c("order") }] } },
    { type: "single", node: "gr_po", label: "Receive Goods involves the supplier of the order", target: { type: "e2o", event: ref("gr-{gr_id}"), object: ref("sup-{supplier_id}"), qualifier: c("supplier") } },
  ],
};

/** A blueprint with one line per node and mapping. */
export function compactJson(b: unknown): string {
  const doc = b as { nodes?: unknown[]; mappings?: unknown[] } & Record<string, unknown>;
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.mappings)) return JSON.stringify(b);
  const { nodes, mappings, ...rest } = doc;
  const head = Object.entries(rest).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
  const list = (xs: unknown[]) => xs.map((x) => `    ${JSON.stringify(x)}`).join(",\n");
  return `{\n${head.join("\n")}\n  "nodes": [\n${list(nodes)}\n  ],\n  "mappings": [\n${list(mappings)}\n  ]\n}`;
}

const CELL_MAX = 80;

/** One block per table with its columns and, if given, sample rows with cells cut at
 *  {@link CELL_MAX} characters. */
export function describeSources(
  catalog: ExtractionCatalog,
  samples?: Record<string, Record<string, TablePreview>>,
): string {
  const blocks: string[] = [];
  for (const sourceId of Object.keys(catalog.tables).sort()) {
    const tables = catalog.tables[sourceId] ?? {};
    for (const name of Object.keys(tables).sort()) {
      const cols = Object.values(tables[name]?.columns ?? {});
      const lines = [
        `## Table "${name}" of source "${sourceId}"`,
        `Columns: ${cols.map((col) => `${col.name} ${col.col_type}`).join(", ")}`,
      ];
      const preview = samples?.[sourceId]?.[name];
      if (preview && preview.rows.length > 0) {
        lines.push(`Sample rows, as ${JSON.stringify(preview.columns)}:`);
        for (const row of preview.rows) {
          lines.push(JSON.stringify(row.map((v) => (v !== null && v.length > CELL_MAX ? `${v.slice(0, CELL_MAX)}...` : v))));
        }
      }
      blocks.push(lines.join("\n"));
    }
  }
  return blocks.join("\n\n");
}

export const SYSTEM_PROMPT = [
  INTRO,
  RULES,
  FORMAT,
  "# Example\n\nA small source:",
  describeSources(EXAMPLE_CATALOG),
  "A blueprint for it:",
  compactJson(EXAMPLE_BLUEPRINT),
].join("\n\n");

const ANSWER = "Answer with the complete blueprint, as one JSON document and nothing else.";
const ANSWER_OR_DONE =
  "Answer with the complete changed blueprint, as one JSON document and nothing else, or only with DONE if nothing should change.";

export function firstMessage(opts: {
  sources: string;
  withSamples: boolean;
  current?: Blueprint;
  request?: string;
}): string {
  const parts = [
    `# Sources\n\nThe schema follows${opts.withSamples ? ", with a few sample rows per table" : ", without values"}.\n\n${opts.sources}`,
  ];
  if (opts.current && (opts.current.nodes.length > 0 || opts.current.mappings.length > 0)) {
    parts.push(
      `# Current blueprint\n\nThe analyst already started this blueprint. Keep what fits the request, and change or extend the rest:\n\n${compactJson(opts.current)}`,
    );
  }
  if (opts.request?.trim()) {
    parts.push(`# Request of the analyst\n\n${opts.request.trim()}`);
  }
  parts.push(`Write the blueprint. ${ANSWER}`);
  return parts.join("\n\n");
}

export function errorsMessage(errors: string[]): string {
  return `Your blueprint was checked. It has these errors. Fix them. ${ANSWER}\n\n${errors.map((e) => `- ${e}`).join("\n")}`;
}

export function notJsonMessage(problem: string): string {
  return `Your answer could not be read as a blueprint: ${problem}. ${ANSWER}`;
}

export function countsMessage(counts: string): string {
  return `Your blueprint ran. Below are counts per mapping, without any values. If it extracts what you intended, answer only with DONE. Otherwise answer with the complete changed blueprint, as one JSON document and nothing else.\n\n${counts}`;
}

export function instructionMessage(text: string): string {
  return `The analyst replies:\n\n${text.trim()}\n\n${ANSWER_OR_DONE}`;
}

export function editedMessage(current: Blueprint): string {
  return `The analyst edited the blueprint in the editor. It is now:\n\n${compactJson(current)}`;
}
