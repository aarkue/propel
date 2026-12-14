import { importBlueprint } from "../edit/blueprint-file";
import { describeValidationError } from "../edit/ValidationBadges";
import { dropReasonLabel, dropReasonRows } from "../edit/results-format";
import { toBlueprint } from "../model";
import type { Blueprint, ExtractionReport, ValidationError } from "../types";
import { PROVIDER_PRESETS } from "./providers";

export type ReadReply = { kind: "done" } | { kind: "blueprint"; blueprint: Blueprint } | { kind: "invalid"; problem: string };

/** A reply is DONE or one blueprint. Models often wrap the JSON in a code fence or in prose, so we
 *  parse from the first to the last brace. */
export function readReply(reply: string): ReadReply {
  const trimmed = reply.trim();
  if (/^\W*DONE\W*$/i.test(trimmed.split("\n")[0] ?? "") && !trimmed.includes("{")) return { kind: "done" };
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return { kind: "invalid", problem: "it contains no JSON object" };
  const parsed = importBlueprint(trimmed.slice(start, end + 1));
  if (!parsed.ok) return { kind: "invalid", problem: parsed.error.replace(/\.$/, "") };
  // Through the editor model, so that the version equals what the canvas shows.
  return { kind: "blueprint", blueprint: toBlueprint(parsed.model) };
}

export function describeErrors(errors: ValidationError[]): string[] {
  return [...new Set(errors.map(describeValidationError))];
}

/** Counts per mapping, without values from the data. */
export function describeCounts(report: ExtractionReport): string {
  const lines = report.per_mapping.map((s) => {
    const name = s.mapping.label || s.mapping.describes;
    const dropped = dropReasonRows(s)
      .map((r) => `${r.count} dropped (${dropReasonLabel(r.reason).toLowerCase()})`)
      .join(", ");
    return `- "${name}": ${s.rows_read} rows read, ${s.entities_emitted} produced${dropped ? `, ${dropped}` : ""}`;
  });
  const f = report.finalize;
  if (f.unresolved_endpoints > 0) lines.push(`- Relations removed because an end does not exist: ${f.unresolved_endpoints}`);
  if (f.objects_created > 0) lines.push(`- Objects created for missing relation ends: ${f.objects_created}`);
  const errorCount = report.errors.length + report.errors_suppressed;
  if (errorCount > 0) lines.push(`- Errors during the run: ${errorCount}`);
  return lines.join("\n");
}

export function blueprintSize(b: Blueprint): string {
  const n = b.nodes.length;
  const m = b.mappings.length;
  return `${n} node${n === 1 ? "" : "s"}, ${m} mapping${m === 1 ? "" : "s"}`;
}

/** About four characters per token. */
export function approxTokens(text: string): string {
  const t = Math.round(text.length / 4);
  return t >= 1000 ? `~${(t / 1000).toFixed(1)}k tokens` : `~${t} tokens`;
}

export type AssistMode = "chat" | "api";

export interface StoredProvider {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface AssistSettings {
  mode: AssistMode;
  providerId: string;
  providers: Record<string, StoredProvider>;
  rememberKeys: boolean;
  includeSamples: boolean;
}

const STORAGE_KEY = "r4pm.blueprint-assist.v1";

export function defaultSettings(): AssistSettings {
  return {
    mode: "chat",
    providerId: "openai",
    providers: Object.fromEntries(
      PROVIDER_PRESETS.map((p) => [p.id, { baseUrl: p.baseUrl, model: p.defaultModel }]),
    ),
    rememberKeys: false,
    includeSamples: true,
  };
}

export function loadSettings(): AssistSettings {
  const base = defaultSettings();
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return base;
    const stored = JSON.parse(raw) as Partial<AssistSettings>;
    const mode = stored.mode === "api" ? "api" : "chat";
    return { ...base, ...stored, mode, providers: { ...base.providers, ...stored.providers } };
  } catch {
    return base;
  }
}

/** Keys are only written if the user opted in. */
export function saveSettings(s: AssistSettings): void {
  const providers = s.rememberKeys
    ? s.providers
    : Object.fromEntries(Object.entries(s.providers).map(([id, { apiKey: _k, ...p }]) => [id, p]));
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({ ...s, providers }));
  } catch {
    // Storage is full or blocked; settings then only last for this session.
  }
}
