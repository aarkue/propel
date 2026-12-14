import { describe, expect, it } from "vitest";
import type { ExtractionCatalog, ExtractionReport } from "../types";
import { describeCounts, readReply } from "./conversation";
import { compactJson, describeSources, firstMessage, SYSTEM_PROMPT } from "./prompts";
import { chat, describeModel, listModels, parseModel, sseData } from "./providers";

const BLUEPRINT = {
  version: 1,
  id_rendering: "raw",
  on_missing_endpoint: "drop",
  on_duplicate_object: "first-wins",
  nodes: [{ id: "po", op: { type: "source", source_id: "db", table: "purchase_order" } }],
  mappings: [],
};

const streamOf = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const bytes = new TextEncoder().encode(text);
      // Split mid-line, as a network stream would.
      c.enqueue(bytes.slice(0, 7));
      c.enqueue(bytes.slice(7));
      c.close();
    },
  });

describe("readReply", () => {
  it("reads a bare blueprint", () => {
    const r = readReply(JSON.stringify(BLUEPRINT));
    expect(r.kind).toBe("blueprint");
    if (r.kind === "blueprint") expect(r.blueprint.nodes[0]?.id).toBe("po");
  });

  it("reads a blueprint wrapped in a code fence and prose", () => {
    const r = readReply(`Here it is:\n\`\`\`json\n${JSON.stringify(BLUEPRINT)}\n\`\`\`\nHope this helps.`);
    expect(r.kind).toBe("blueprint");
  });

  it("recognizes DONE", () => {
    expect(readReply("DONE").kind).toBe("done");
    expect(readReply("**DONE**").kind).toBe("done");
  });

  it("explains what is wrong", () => {
    expect(readReply("I cannot do that.")).toEqual({ kind: "invalid", problem: "it contains no JSON object" });
    const r = readReply('{"nodes": []}');
    expect(r.kind).toBe("invalid");
  });
});

describe("prompts", () => {
  const catalog: ExtractionCatalog = {
    domains: {},
    tables: {
      db: {
        orders: {
          name: "orders",
          columns: {
            id: { name: "id", col_type: "INTEGER", nullable: false },
            note: { name: "note", col_type: "TEXT", nullable: true },
          },
        },
      },
    },
  };

  it("describes tables, columns and cut sample rows", () => {
    const text = describeSources(catalog, {
      db: { orders: { columns: ["id", "note"], rows: [["1", "x".repeat(200)], ["2", null]] } },
    });
    expect(text).toContain('## Table "orders" of source "db"');
    expect(text).toContain("Columns: id INTEGER, note TEXT");
    expect(text).toContain(`["1","${"x".repeat(80)}..."]`);
    expect(text).toContain('["2",null]');
  });

  it("includes the current blueprint and the request only when given", () => {
    const empty = firstMessage({ sources: "S", withSamples: false });
    expect(empty).not.toContain("Current blueprint");
    expect(empty).not.toContain("Request of the analyst");
    const full = firstMessage({
      sources: "S",
      withSamples: true,
      current: BLUEPRINT as never,
      request: "Focus on orders",
    });
    expect(full).toContain("# Current blueprint");
    expect(full).toContain("Focus on orders");
  });

  it("keeps the example blueprint valid JSON", () => {
    const start = SYSTEM_PROMPT.indexOf("A blueprint for it:") + "A blueprint for it:".length;
    expect(() => JSON.parse(SYSTEM_PROMPT.slice(start))).not.toThrow();
    expect(JSON.parse(compactJson(BLUEPRINT))).toEqual(BLUEPRINT);
  });
});

describe("describeCounts", () => {
  it("lists counts per mapping and only nonzero drops", () => {
    const report = {
      errors: [],
      errors_suppressed: 0,
      finalize: { duplicates_removed: 0, objects_created: 0, resolved_relations: 0, unresolved_endpoints: 3 },
      per_mapping: [
        {
          mapping: { describes: 'event "Create"', index: 0, label: "Create order" },
          rows_read: 10,
          entities_emitted: 8,
          deduplicated: 0,
          dropped: { MissingTimestamp: 2, PredicateExcluded: 0 },
        },
      ],
      pushdown_declined: [],
      rows_materialized: 0,
    } as unknown as ExtractionReport;
    const text = describeCounts(report);
    expect(text).toContain('"Create order": 10 rows read, 8 produced, 2 dropped (no timestamp in the row)');
    expect(text).not.toContain("filter");
    expect(text).toContain("does not exist: 3");
  });
});

describe("providers", () => {
  it("splits server-sent events across chunks", async () => {
    const out: string[] = [];
    for await (const d of sseData(streamOf('data: {"a":1}\n\ndata: [DONE]\n'))) out.push(d);
    expect(out).toEqual(['{"a":1}', "[DONE]"]);
  });

  it("assembles an OpenAI-style stream and reports a cut-off reply", async () => {
    const body = [
      'data: {"choices":[{"delta":{"content":"{\\"a\\""}}]}',
      'data: {"choices":[{"delta":{"content":": 1}"},"finish_reason":"length"}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    let seen: RequestInit | undefined;
    const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
      seen = init;
      return new Response(streamOf(body), { status: 200 });
    }) as typeof fetch;
    const r = await chat(
      { kind: "openai", baseUrl: "https://x/v1/", apiKey: "k", model: "m" },
      "sys",
      [{ role: "user", content: "hi" }],
      { fetch: fakeFetch },
    );
    expect(r.text).toBe('{"a": 1}');
    expect(r.stopProblem).toMatch(/cut off/);
    expect((seen?.headers as Record<string, string>).authorization).toBe("Bearer k");
    expect(JSON.parse(seen?.body as string).messages[0]).toEqual({ role: "system", content: "sys" });
  });

  it("assembles an Anthropic stream", async () => {
    const body = [
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"DO"}}',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"NE"}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
      "",
    ].join("\n");
    const fakeFetch = (async () => new Response(streamOf(body), { status: 200 })) as typeof fetch;
    const r = await chat({ kind: "anthropic", baseUrl: "https://x/v1", apiKey: "k", model: "m" }, "sys", [], {
      fetch: fakeFetch,
    });
    expect(r).toEqual({ text: "DONE", stopProblem: undefined });
  });

  it("turns an HTTP error into a readable message", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ error: { message: "bad key" } }), {
        status: 401,
        statusText: "Unauthorized",
      })) as typeof fetch;
    await expect(
      chat({ kind: "openai", baseUrl: "https://x/v1", apiKey: "k", model: "m" }, "s", [], { fetch: fakeFetch }),
    ).rejects.toThrow(/401 Unauthorized: bad key\. Check the API key/);
  });
});

describe("models", () => {
  it("reads the facts that providers add", () => {
    const anthropic = parseModel({
      id: "claude-x",
      display_name: "Claude X",
      created_at: "2026-03-01T00:00:00Z",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
    });
    expect(anthropic).toMatchObject({ id: "claude-x", name: "Claude X", context: 1_000_000, maxOutput: 128_000 });
    const openrouter = parseModel({
      id: "a/b",
      name: "B",
      context_length: 200_000,
      pricing: { prompt: "0.000003", completion: "0.000015" },
    });
    expect(openrouter?.price?.input).toBeCloseTo(3);
    expect(describeModel(openrouter as never)).toBe("200k context, $3 / $15 per 1M tokens");
    expect(parseModel({ object: "model" })).toBeNull();
  });

  it("lists chat models only, newest first", async () => {
    const fakeFetch = (async () =>
      Response.json({
        data: [
          { id: "old", created: 1 },
          { id: "text-embedding-3", created: 5 },
          { id: "new", created: 9 },
        ],
      })) as typeof fetch;
    const models = await listModels({ kind: "openai", baseUrl: "https://x/v1", apiKey: "k", model: "" }, { fetch: fakeFetch });
    expect(models.map((m) => m.id)).toEqual(["new", "old"]);
  });
});
