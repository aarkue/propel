// Calls to the Anthropic Messages API and to the OpenAI chat completions API, which most other
// providers also offer. Plain `fetch`, so a host can replace the transport.

export type ProviderKind = "anthropic" | "openai";

export interface ProviderPreset {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
  defaultModel: string;
  needsKey: boolean;
  /** Where to get a key, shown next to the key field. */
  keyUrl?: string;
  /** Set when web pages cannot call the provider (no CORS headers). */
  browserBlocked?: string;
  hint?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    kind: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "",
    needsKey: true,
    keyUrl: "platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-opus-5-5",
    needsKey: true,
    keyUrl: "platform.claude.com",
  },
  {
    id: "kiconnect",
    label: "KI:connect.nrw",
    kind: "openai",
    baseUrl: "https://chat.kiconnect.nrw/api/v1",
    defaultModel: "",
    needsKey: true,
    keyUrl: "chat.kiconnect.nrw",
    browserBlocked: "KI:connect does not accept requests from web pages. Use the desktop app, or use a chat instead.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "",
    needsKey: true,
    keyUrl: "openrouter.ai/keys",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    kind: "openai",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "",
    needsKey: false,
    hint: "In a browser, start Ollama with OLLAMA_ORIGINS=* to allow requests from this page.",
  },
  {
    id: "custom",
    label: "Other (OpenAI-compatible)",
    kind: "openai",
    baseUrl: "",
    defaultModel: "",
    needsKey: false,
  },
];

export const presetById = (id: string): ProviderPreset =>
  PROVIDER_PRESETS.find((p) => p.id === id) ?? (PROVIDER_PRESETS[0] as ProviderPreset);

export interface ProviderConfig {
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

type Fetch = typeof fetch;

const ANTHROPIC_MAX_TOKENS = 64000;

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path}`;
}

function headersFor(cfg: ProviderConfig): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (cfg.kind === "anthropic") {
    h["anthropic-version"] = "2023-06-01";
    // The user types their own key into this page, which is the case this header exists for.
    h["anthropic-dangerous-direct-browser-access"] = "true";
    if (cfg.apiKey) h["x-api-key"] = cfg.apiKey;
  } else if (cfg.apiKey) {
    h.authorization = `Bearer ${cfg.apiKey}`;
  }
  return h;
}

async function failure(res: Response): Promise<Error> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 300);
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    const e = parsed.error;
    message = (typeof e === "string" ? e : e?.message) ?? parsed.message ?? message;
  } catch {
    // Not JSON.
  }
  const hint =
    res.status === 401 || res.status === 403
      ? " Check the API key."
      : res.status === 404
        ? " Check the URL and the model."
        : "";
  return new Error(`${res.status} ${res.statusText}: ${message || "no details"}.${hint}`.replace("..", "."));
}

// In a browser, "Failed to fetch" usually means the provider refused the page (CORS).
function networkError(e: unknown, cfg: ProviderConfig): Error {
  if (e instanceof DOMException && e.name === "AbortError") return e as Error;
  const msg = e instanceof Error ? e.message : String(e);
  return new Error(`Could not reach ${cfg.baseUrl} (${msg}). The provider might not accept requests from web pages.`);
}

/** The `data:` payloads of a server-sent event stream, also from a body that arrives in one piece. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trimStart();
      nl = buffer.indexOf("\n");
    }
    if (done) {
      if (buffer.startsWith("data:")) yield buffer.slice(5).trimStart();
      return;
    }
  }
}

export interface ChatResult {
  text: string;
  /** Why the reply is incomplete, if it is. */
  stopProblem?: string;
}

export async function chat(
  cfg: ProviderConfig,
  system: string,
  messages: ChatMessage[],
  opts: { fetch?: Fetch; signal?: AbortSignal; onText?: (textSoFar: string) => void } = {},
): Promise<ChatResult> {
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const body =
    cfg.kind === "anthropic"
      ? { model: cfg.model, max_tokens: ANTHROPIC_MAX_TOKENS, stream: true, system, messages }
      : { model: cfg.model, stream: true, messages: [{ role: "system", content: system }, ...messages] };
  let res: Response;
  try {
    res = await doFetch(endpoint(cfg.baseUrl, cfg.kind === "anthropic" ? "messages" : "chat/completions"), {
      method: "POST",
      headers: headersFor(cfg),
      body: JSON.stringify(body),
      signal: opts.signal,
    });
  } catch (e) {
    throw networkError(e, cfg);
  }
  if (!res.ok) throw await failure(res);
  if (!res.body) throw new Error("The provider sent an empty reply.");

  let text = "";
  let stopProblem: string | undefined;
  for await (const data of sseData(res.body)) {
    if (data === "[DONE]") break;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }
    if (cfg.kind === "anthropic") {
      if (event.type === "content_block_delta") {
        const delta = event.delta as { type?: string; text?: string };
        if (delta.type === "text_delta" && delta.text) text += delta.text;
      } else if (event.type === "message_delta") {
        const stop = (event.delta as { stop_reason?: string }).stop_reason;
        if (stop === "max_tokens") stopProblem = "The reply reached the length limit and was cut off.";
        if (stop === "refusal") stopProblem = "The model declined to answer.";
      } else if (event.type === "error") {
        throw new Error((event.error as { message?: string })?.message ?? "The provider reported an error.");
      }
    } else {
      if (event.error) {
        const e = event.error as { message?: string } | string;
        throw new Error(typeof e === "string" ? e : (e.message ?? "The provider reported an error."));
      }
      const choice = (event.choices as { delta?: { content?: string }; finish_reason?: string }[] | undefined)?.[0];
      if (choice?.delta?.content) text += choice.delta.content;
      if (choice?.finish_reason === "length") stopProblem = "The reply reached the length limit and was cut off.";
      if (choice?.finish_reason === "content_filter") stopProblem = "The provider filtered the reply.";
    }
    opts.onText?.(text);
  }
  return { text, stopProblem };
}

export interface ModelInfo {
  id: string;
  name?: string;
  /** Context window in tokens. */
  context?: number;
  maxOutput?: number;
  /** US dollars per million input and output tokens. */
  price?: { input: number; output: number };
  /** Release time in milliseconds. */
  created?: number;
}

// Models of an OpenAI-compatible list that cannot write text (embeddings, speech, images).
const NOT_CHAT = /embed|tts|whisper|dall-e|davinci|babbage|moderation|image|audio|realtime|transcribe|search|sora/i;

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** Reads the fields that providers add to `GET /models`: Anthropic (`display_name`,
 *  `max_input_tokens`), OpenRouter (`name`, `context_length`, `pricing` per token), and vLLM
 *  (`max_model_len`). OpenAI itself only gives the id and the creation time. */
export function parseModel(raw: Record<string, unknown>): ModelInfo | null {
  const id = typeof raw.id === "string" ? raw.id : undefined;
  if (!id) return null;
  const pricing = raw.pricing as { prompt?: unknown; completion?: unknown } | undefined;
  const input = num(pricing?.prompt);
  const output = num(pricing?.completion);
  const createdSec = num(raw.created);
  const createdIso = typeof raw.created_at === "string" ? Date.parse(raw.created_at) : Number.NaN;
  const topProvider = raw.top_provider as { max_completion_tokens?: unknown } | undefined;
  return {
    id,
    name: (typeof raw.display_name === "string" && raw.display_name) || (typeof raw.name === "string" && raw.name) || undefined,
    context: num(raw.max_input_tokens) ?? num(raw.context_length) ?? num(raw.context_window) ?? num(raw.max_model_len),
    maxOutput: num(raw.max_tokens) ?? num(topProvider?.max_completion_tokens),
    price: input !== undefined && output !== undefined ? { input: input * 1e6, output: output * 1e6 } : undefined,
    created: createdSec !== undefined ? createdSec * 1000 : Number.isNaN(createdIso) ? undefined : createdIso,
  };
}

/** The chat models of the provider, newest first. */
export async function listModels(cfg: ProviderConfig, opts: { fetch?: Fetch } = {}): Promise<ModelInfo[]> {
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const { "content-type": _ct, ...headers } = headersFor(cfg);
  let res: Response;
  try {
    res = await doFetch(endpoint(cfg.baseUrl, cfg.kind === "anthropic" ? "models?limit=1000" : "models"), {
      method: "GET",
      headers,
    });
  } catch (e) {
    throw networkError(e, cfg);
  }
  if (!res.ok) throw await failure(res);
  const json = (await res.json()) as { data?: Record<string, unknown>[] };
  return (json.data ?? [])
    .map(parseModel)
    .filter((m): m is ModelInfo => !!m && !NOT_CHAT.test(m.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id));
}

const compact = (n: number) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);
const dollars = (n: number) => `$${n < 1 ? +n.toFixed(2) : +n.toFixed(1)}`;

/** One line of model facts for the picker, e.g. "200k context, $3 / $15 per 1M tokens, Mar 2026". */
export function describeModel(m: ModelInfo): string {
  const parts: string[] = [];
  if (m.context) parts.push(`${compact(m.context)} context`);
  if (m.price) {
    parts.push(
      m.price.input === 0 && m.price.output === 0
        ? "free"
        : `${dollars(m.price.input)} / ${dollars(m.price.output)} per 1M tokens`,
    );
  }
  if (m.created) {
    parts.push(new Date(m.created).toLocaleDateString(undefined, { month: "short", year: "numeric" }));
  }
  return parts.join(", ");
}
