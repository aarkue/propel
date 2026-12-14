// A side panel that asks a language model for a blueprint, checks every answer with the host's
// validator, and keeps each answer as a version that can be restored.
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Flex,
  IconButton,
  RadioCards,
  SearchSelect,
  Select,
  Spinner,
  Switch,
  Text,
  TextArea,
  TextField,
} from "@r4pm/components/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PiArrowCounterClockwise,
  PiArrowUp,
  PiCaretDown,
  PiCaretRight,
  PiCheck,
  PiCheckCircle,
  PiClipboardText,
  PiInfo,
  PiPlay,
  PiSparkle,
  PiStop,
  PiWarningCircle,
  PiX,
} from "react-icons/pi";
import { useEditContext } from "../edit/edit-context";
import { type EditorBlueprint, fromBlueprint, toBlueprint } from "../model";
import type { Blueprint, TablePreview } from "../types";
import {
  type AssistMode,
  type AssistSettings,
  approxTokens,
  blueprintSize,
  describeCounts,
  describeErrors,
  loadSettings,
  readReply,
  saveSettings,
} from "./conversation";
import {
  countsMessage,
  describeSources,
  editedMessage,
  errorsMessage,
  firstMessage,
  instructionMessage,
  notJsonMessage,
  SYSTEM_PROMPT,
} from "./prompts";
import {
  type ChatMessage,
  chat,
  describeModel,
  listModels,
  type ModelInfo,
  PROVIDER_PRESETS,
  type ProviderConfig,
  presetById,
} from "./providers";

/** Passing any options, even `{}`, enables the assistant. */
export interface AssistOptions {
  /** Replaces `fetch` for requests to the provider, e.g., to send them through a desktop app,
   *  which can also reach providers that refuse requests from web pages. */
  fetch?: typeof fetch;
}

/** Faulty answers in a row that are sent back without asking the user. */
const AUTO_FIX_LIMIT = 2;
const SAMPLE_ROWS = 3;

interface Version {
  n: number;
  blueprint: Blueprint;
  json: string;
  origin: "before" | "model";
  status: "checking" | "valid" | "issues" | "unchecked";
  issues: string[];
  counts?: string;
}

type Entry =
  | { kind: "you"; text: string }
  | { kind: "version"; n: number }
  | { kind: "note"; text: string; tone: "info" | "error" | "success" };

interface Outgoing {
  content: string;
  label: string;
}

type ModelList = { state: "idle" } | { state: "loading" } | { state: "error"; message: string } | { state: "ok"; models: ModelInfo[] };

type SetSettings = (fn: (s: AssistSettings) => AssistSettings) => void;

export function AssistPanel({
  options,
  onApply,
  onClose,
}: {
  options: AssistOptions;
  onApply: (model: EditorBlueprint) => void;
  onClose: () => void;
}) {
  const edit = useEditContext();
  const [settings, setSettingsState] = useState<AssistSettings>(loadSettings);
  const setSettings = useCallback<SetSettings>((fn) => {
    setSettingsState((s) => {
      const next = fn(s);
      saveSettings(next);
      return next;
    });
  }, []);

  const [versions, setVersions] = useState<Version[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [pending, setPending] = useState<Outgoing | null>(null);
  const [unsent, setUnsent] = useState<Outgoing | null>(null);
  const [busy, setBusy] = useState<{ phase: "samples" | "model"; chars: number } | null>(null);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [modelList, setModelList] = useState<ModelList>({ state: "idle" });

  const messages = useRef<ChatMessage[]>([]);
  const lastModelJson = useRef<string | null>(null);
  const autoFixes = useRef(0);
  const versionCounter = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const editRef = useRef(edit);
  editRef.current = edit;

  const model = edit?.model;
  const currentBlueprint = useMemo(() => (model ? toBlueprint(model) : undefined), [model]);
  const currentJson = useMemo(() => (currentBlueprint ? JSON.stringify(currentBlueprint) : ""), [currentBlueprint]);
  const currentRef = useRef({ blueprint: currentBlueprint, json: currentJson });
  currentRef.current = { blueprint: currentBlueprint, json: currentJson };

  const scroller = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll down when the conversation grows.
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [entries.length, pending, busy !== null]);

  const preset = presetById(settings.providerId);
  const stored = settings.providers[preset.id] ?? { baseUrl: preset.baseUrl, model: preset.defaultModel };
  const provider: ProviderConfig = {
    kind: preset.kind,
    baseUrl: stored.baseUrl,
    model: stored.model,
    apiKey: stored.apiKey ?? "",
  };
  const blockedHere = !!preset.browserBlocked && !options.fetch;
  const canList = !!provider.baseUrl && (!preset.needsKey || !!provider.apiKey) && !blockedHere;
  const providerReady = canList && !!provider.model;
  const mode: AssistMode = settings.mode;
  const ready = mode === "chat" || providerReady;
  const started = messages.current.length > 0 || pending !== null || entries.length > 0;
  const hasTables = !!edit && Object.values(edit.catalog.tables).some((t) => Object.keys(t).length > 0);
  const selectedModel = modelList.state === "ok" ? modelList.models.find((m) => m.id === provider.model) : undefined;

  // Listing the models also tells the user whether the key works.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `provider` is rebuilt each render; its fields are listed.
  useEffect(() => {
    if (mode !== "api" || !canList) {
      setModelList({ state: "idle" });
      return;
    }
    let cancelled = false;
    setModelList({ state: "loading" });
    const t = setTimeout(() => {
      listModels(provider, { fetch: options.fetch })
        .then((models) => !cancelled && setModelList({ state: "ok", models }))
        .catch((e) => !cancelled && setModelList({ state: "error", message: e instanceof Error ? e.message : String(e) }));
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [mode, canList, preset.id, provider.baseUrl, provider.apiKey, options.fetch]);

  const note = (text: string, tone: "info" | "error" | "success" = "info") =>
    setEntries((e) => [...e, { kind: "note", text, tone }]);

  const addVersion = (blueprint: Blueprint, origin: Version["origin"]): Version => {
    const v: Version = {
      n: origin === "before" ? 0 : ++versionCounter.current,
      blueprint,
      json: JSON.stringify(blueprint),
      origin,
      status: "checking",
      issues: [],
    };
    setVersions((vs) => [...vs, v]);
    setEntries((e) => [...e, { kind: "version", n: v.n }]);
    return v;
  };

  const patchVersion = (json: string, patch: Partial<Version>) =>
    setVersions((vs) => vs.map((v) => (v.json === json ? { ...v, ...patch } : v)));

  const validate = async (blueprint: Blueprint): Promise<string[] | null> => {
    const e = editRef.current;
    if (!e?.callbacks.onValidate) return null;
    try {
      return describeErrors(await e.callbacks.onValidate(blueprint, e.catalog));
    } catch (err) {
      return [`The check failed: ${err instanceof Error ? err.message : String(err)}`];
    }
  };

  /** Prepends the canvas, if the user changed it since the last answer. */
  const withEdits = (content: string): string => {
    const { blueprint, json } = currentRef.current;
    if (lastModelJson.current === null || !blueprint || json === lastModelJson.current) return content;
    lastModelJson.current = json;
    return `${editedMessage(blueprint)}\n\n${content}`;
  };

  const send = async (out: Outgoing) => {
    setEntries((e) => [...e, { kind: "you", text: out.label }]);
    setUnsent(null);
    if (settingsRef.current.mode === "chat") {
      setPending(out);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setBusy({ phase: "model", chars: 0 });
    try {
      const result = await chat(provider, SYSTEM_PROMPT, [...messages.current, { role: "user", content: out.content }], {
        fetch: options.fetch,
        signal: controller.signal,
        onText: (t) => setBusy({ phase: "model", chars: t.length }),
      });
      setBusy(null);
      await receive(out.content, result.text, result.stopProblem);
    } catch (err) {
      setBusy(null);
      note(controller.signal.aborted ? "Stopped." : err instanceof Error ? err.message : String(err), controller.signal.aborted ? "info" : "error");
      setUnsent(out);
    } finally {
      abort.current = null;
    }
  };

  const followUp = (content: string, label: string) => {
    const out = { content, label };
    if (settingsRef.current.mode === "chat") {
      void send(out);
    } else if (autoFixes.current < AUTO_FIX_LIMIT) {
      autoFixes.current++;
      void send(out);
    } else {
      setUnsent(out);
    }
  };

  const receive = async (sent: string, reply: string, stopProblem?: string) => {
    messages.current = [...messages.current, { role: "user", content: sent }, { role: "assistant", content: reply }];
    const read = readReply(reply);
    if (read.kind === "done") {
      note("The model has nothing more to change.", "success");
      autoFixes.current = 0;
      return;
    }
    if (read.kind === "invalid") {
      note(stopProblem ?? `The answer is not a blueprint: ${read.problem}.`, "error");
      followUp(notJsonMessage(stopProblem ?? read.problem), "Asked again for a blueprint");
      return;
    }
    const v = addVersion(read.blueprint, "model");
    lastModelJson.current = v.json;
    onApply(fromBlueprint(read.blueprint));
    const issues = await validate(read.blueprint);
    if (issues === null) {
      patchVersion(v.json, { status: "unchecked" });
      return;
    }
    patchVersion(v.json, { status: issues.length ? "issues" : "valid", issues });
    if (issues.length === 0) {
      autoFixes.current = 0;
      return;
    }
    followUp(errorsMessage(issues), `Sent ${issues.length} issue${issues.length === 1 ? "" : "s"} back`);
  };

  const collectSamples = async (): Promise<Record<string, Record<string, TablePreview>>> => {
    const e = editRef.current;
    if (!e) return {};
    const out: Record<string, Record<string, TablePreview>> = {};
    const jobs: [string, string][] = [];
    for (const [sourceId, tables] of Object.entries(e.catalog.tables)) {
      for (const table of Object.keys(tables)) {
        const known = e.catalog.previews?.[sourceId]?.[table];
        if (known) out[sourceId] = { ...out[sourceId], [table]: { ...known, rows: known.rows.slice(0, SAMPLE_ROWS) } };
        else if (e.callbacks.onTablePreview) jobs.push([sourceId, table]);
      }
    }
    for (let i = 0; i < jobs.length; i += 6) {
      await Promise.all(
        jobs.slice(i, i + 6).map(async ([sourceId, table]) => {
          try {
            const p = await e.callbacks.onTablePreview?.(e.connections, sourceId, table, SAMPLE_ROWS);
            if (p) out[sourceId] = { ...out[sourceId], [table]: p };
          } catch {
            // The table is still described by its columns.
          }
        }),
      );
    }
    return out;
  };

  const begin = async () => {
    const e = editRef.current;
    if (!e) return;
    setSetupOpen(false);
    let samples: Record<string, Record<string, TablePreview>> | undefined;
    if (settingsRef.current.includeSamples) {
      setBusy({ phase: "samples", chars: 0 });
      samples = await collectSamples();
      setBusy(null);
    }
    const { blueprint } = currentRef.current;
    if (blueprint && (blueprint.nodes.length > 0 || blueprint.mappings.length > 0)) {
      const v = addVersion(blueprint, "before");
      patchVersion(v.json, { status: e.errors.length ? "issues" : "valid", issues: describeErrors(e.errors) });
    }
    const content = firstMessage({
      sources: describeSources(e.catalog, samples),
      withSamples: !!samples,
      current: blueprint,
      request: input,
    });
    const tokens = (SYSTEM_PROMPT.length + content.length) / 4;
    if (settingsRef.current.mode === "api" && selectedModel?.context && tokens > selectedModel.context * 0.8) {
      note(
        `The prompt has about ${Math.round(tokens / 1000)}k tokens, close to the ${Math.round(selectedModel.context / 1000)}k tokens this model can read. Turning off sample rows makes it shorter.`,
      );
    }
    autoFixes.current = 0;
    const label = input.trim() || "Create a blueprint for these sources.";
    setInput("");
    await send({ content, label });
  };

  const sendInput = () => {
    const parts = [unsent?.content, input.trim() ? instructionMessage(input) : undefined].filter(Boolean);
    if (parts.length === 0) return;
    autoFixes.current = 0;
    const label = input.trim() || unsent?.label || "";
    setInput("");
    void send({ content: withEdits(parts.join("\n\n")), label });
  };

  const sendCounts = async () => {
    const e = editRef.current;
    if (!e?.callbacks.onReport || !currentBlueprint) return;
    setRunning(true);
    try {
      const counts = describeCounts(await e.callbacks.onReport(currentBlueprint, e.connections, e.catalog));
      patchVersion(currentJson, { counts });
      autoFixes.current = 0;
      await send({ content: withEdits(countsMessage(counts)), label: "Ran the blueprint and sent the counts" });
    } catch (err) {
      note(`The run failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setRunning(false);
    }
  };

  const reset = () => {
    abort.current?.abort();
    messages.current = [];
    lastModelJson.current = null;
    autoFixes.current = 0;
    versionCounter.current = 0;
    setVersions([]);
    setEntries([]);
    setPending(null);
    setUnsent(null);
    setInput("");
  };

  if (!edit) return null;
  const versionByN = new Map(versions.map((v) => [v.n, v]));
  const submit = () => (started ? sendInput() : void begin());
  const submitDisabled =
    !!busy || !ready || (started ? !input.trim() && !unsent : !hasTables);

  return (
    <Flex
      direction="column"
      style={{
        position: "absolute",
        top: 52,
        right: 8,
        bottom: 8,
        width: 400,
        zIndex: 10,
        background: "var(--color-panel-solid)",
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-4)",
        boxShadow: "var(--shadow-5)",
        overflow: "hidden",
      }}
    >
      <Flex align="center" gap="2" px="3" py="2" style={{ borderBottom: "1px solid var(--gray-a4)" }}>
        <PiSparkle color="var(--accent-9)" />
        <Text size="2" weight="bold" style={{ flex: 1 }}>
          Blueprint assistant
        </Text>
        {started && (
          <IconButton size="1" variant="ghost" color="gray" title="Start over" onClick={reset}>
            <PiArrowCounterClockwise />
          </IconButton>
        )}
        <IconButton size="1" variant="ghost" color="gray" title="Close" onClick={onClose}>
          <PiX />
        </IconButton>
      </Flex>

      <Box ref={scroller} p="3" style={{ flex: 1, overflowY: "auto" }}>
        <Flex direction="column" gap="3">
          {!started && (
            <Text size="2" color="gray">
              A language model can create a blueprint for your sources. Each of its answers is shown on the canvas
              and checked, and earlier versions can be restored.
            </Text>
          )}

          {started && !setupOpen ? (
            <SetupSummary
              text={mode === "chat" ? "Using a chat (copy and paste)" : `${preset.label}, ${provider.model || "no model"}`}
              onChange={() => setSetupOpen(true)}
            />
          ) : (
            <Setup
              settings={settings}
              setSettings={setSettings}
              hostFetch={options.fetch}
              modelList={modelList}
              onDone={started ? () => setSetupOpen(false) : undefined}
            />
          )}

          {entries.map((e, i) => {
            if (e.kind === "you") return <YouBubble key={i} text={e.text} />;
            if (e.kind === "note") return <Note key={i} text={e.text} tone={e.tone} />;
            const v = versionByN.get(e.n);
            return v ? (
              <VersionCard
                key={i}
                version={v}
                onCanvas={v.json === currentJson}
                onRestore={() => onApply(fromBlueprint(v.blueprint))}
              />
            ) : null;
          })}

          {busy && (
            <Flex align="center" gap="2">
              <Spinner size="1" />
              <Text size="1" color="gray" style={{ flex: 1 }}>
                {busy.phase === "samples"
                  ? "Reading sample rows"
                  : busy.chars === 0
                    ? `Waiting for ${provider.model}`
                    : `Receiving the answer (${(busy.chars / 1000).toFixed(1)}k characters)`}
              </Text>
              {busy.phase === "model" && (
                <Button size="1" variant="soft" color="gray" onClick={() => abort.current?.abort()}>
                  <PiStop /> Stop
                </Button>
              )}
            </Flex>
          )}
        </Flex>
      </Box>

      <Box p="3" style={{ borderTop: "1px solid var(--gray-a4)", background: "var(--gray-a2)" }}>
        {pending ? (
          <ChatSteps
            pending={pending}
            first={messages.current.length === 0}
            onAnswer={(answer) => {
              const sent = pending.content;
              setPending(null);
              void receive(sent, answer);
            }}
            onCancel={() => {
              setUnsent(pending);
              setPending(null);
            }}
          />
        ) : (
          <Flex direction="column" gap="2">
            {unsent && (
              <Callout.Root size="1" color="amber">
                <Callout.Icon>
                  <PiWarningCircle />
                </Callout.Icon>
                <Callout.Text>Not sent yet: {unsent.label.toLowerCase()}. Send it with or without a comment.</Callout.Text>
              </Callout.Root>
            )}
            <TextArea
              size="2"
              rows={started ? 2 : 3}
              placeholder={
                started
                  ? "Ask for a change, e.g., 'Also extract invoices'"
                  : "Optional: what is the log for? e.g., 'Orders and their deliveries'"
              }
              value={input}
              onChange={(ev) => setInput(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey) && !submitDisabled) {
                  ev.preventDefault();
                  submit();
                }
              }}
            />
            <Flex gap="2" align="center">
              {started && edit.callbacks.onReport && (
                <Button
                  size="1"
                  variant="ghost"
                  color="gray"
                  disabled={!!busy || running || !ready || !currentBlueprint?.mappings.length}
                  title="Runs the blueprint and sends how many events, objects and relations each mapping produced, without any values"
                  onClick={() => void sendCounts()}
                >
                  {running ? <Spinner size="1" /> : <PiPlay />} Run and send counts
                </Button>
              )}
              <Box style={{ flex: 1 }} />
              {!started && !hasTables && (
                <Text size="1" color="gray">
                  Connect a source first.
                </Text>
              )}
              <Button size="2" disabled={submitDisabled} onClick={submit}>
                {started ? (
                  <>
                    <PiArrowUp /> Send
                  </>
                ) : (
                  <>
                    <PiSparkle /> {mode === "chat" ? "Create prompt" : "Create blueprint"}
                  </>
                )}
              </Button>
            </Flex>
          </Flex>
        )}
      </Box>
    </Flex>
  );
}

function Setup({
  settings,
  setSettings,
  hostFetch,
  modelList,
  onDone,
}: {
  settings: AssistSettings;
  setSettings: SetSettings;
  hostFetch?: typeof fetch;
  modelList: ModelList;
  onDone?: () => void;
}) {
  return (
    <Flex direction="column" gap="3">
      <RadioCards.Root
        size="1"
        columns="1"
        gap="2"
        value={settings.mode}
        onValueChange={(m) => setSettings((s) => ({ ...s, mode: m as AssistMode }))}
      >
        <RadioCards.Item value="chat" style={{ justifyContent: "flex-start" }}>
          <Flex direction="column" gap="1">
            <Text size="2" weight="bold">
              Use a chat you already have
            </Text>
            <Text size="1" color="gray">
              For example, ChatGPT, Claude or KI:connect in your browser. You copy a prompt into the chat and
              paste its answer back here. No setup needed.
            </Text>
          </Flex>
        </RadioCards.Item>
        <RadioCards.Item value="api" style={{ justifyContent: "flex-start" }}>
          <Flex direction="column" gap="1">
            <Text size="2" weight="bold">
              Connect with an API key
            </Text>
            <Text size="1" color="gray">
              The assistant sends the prompt itself and fixes reported issues on its own. Needs an API key from a
              provider such as OpenAI or Anthropic.
            </Text>
          </Flex>
        </RadioCards.Item>
      </RadioCards.Root>

      {settings.mode === "api" && (
        <ProviderFields settings={settings} setSettings={setSettings} hostFetch={hostFetch} modelList={modelList} />
      )}

      <Text as="label" size="1" color="gray">
        <Flex gap="2" align="center">
          <Switch
            size="1"
            checked={settings.includeSamples}
            onCheckedChange={(v) => setSettings((s) => ({ ...s, includeSamples: v }))}
          />
          Include {SAMPLE_ROWS} sample rows per table. Without them, only table and column names are sent.
        </Flex>
      </Text>

      {onDone && (
        <Flex justify="end">
          <Button size="1" variant="soft" onClick={onDone}>
            <PiCheck /> Done
          </Button>
        </Flex>
      )}
    </Flex>
  );
}

function SetupSummary({ text, onChange }: { text: string; onChange: () => void }) {
  return (
    <Flex align="center" gap="2" px="2" py="1" style={{ background: "var(--gray-a3)", borderRadius: "var(--radius-2)" }}>
      <Text size="1" color="gray" truncate style={{ flex: 1 }}>
        {text}
      </Text>
      <Button size="1" variant="ghost" onClick={onChange}>
        Change
      </Button>
    </Flex>
  );
}

function ProviderFields({
  settings,
  setSettings,
  hostFetch,
  modelList,
}: {
  settings: AssistSettings;
  setSettings: SetSettings;
  hostFetch?: typeof fetch;
  modelList: ModelList;
}) {
  const preset = presetById(settings.providerId);
  const stored = settings.providers[preset.id] ?? { baseUrl: preset.baseUrl, model: preset.defaultModel };
  const [typeModel, setTypeModel] = useState(false);
  const patch = (p: Partial<typeof stored>) =>
    setSettings((s) => ({ ...s, providers: { ...s.providers, [preset.id]: { ...stored, ...p } } }));
  const models = modelList.state === "ok" ? modelList.models : [];
  const selected = models.find((m) => m.id === stored.model) ?? (stored.model ? { id: stored.model } : null);

  return (
    <Card size="1">
      <Flex direction="column" gap="3">
        <Field label="Provider">
          <Select.Root size="2" value={preset.id} onValueChange={(id) => setSettings((s) => ({ ...s, providerId: id }))}>
            <Select.Trigger />
            <Select.Content>
              {PROVIDER_PRESETS.map((p) => (
                <Select.Item key={p.id} value={p.id}>
                  {p.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
          {preset.browserBlocked && !hostFetch && (
            <Text size="1" color="amber">
              {preset.browserBlocked}
            </Text>
          )}
          {preset.hint && !hostFetch && (
            <Text size="1" color="gray">
              {preset.hint}
            </Text>
          )}
        </Field>

        {(preset.id === "custom" || preset.id === "ollama") && (
          <Field label="URL">
            <TextField.Root
              size="2"
              value={stored.baseUrl}
              placeholder="https://.../v1"
              onChange={(e) => patch({ baseUrl: e.target.value })}
            />
          </Field>
        )}

        <Field label={preset.needsKey ? "API key" : "API key (optional)"} hint={preset.keyUrl && `Create one at ${preset.keyUrl}`}>
          <TextField.Root
            size="2"
            type="password"
            autoComplete="off"
            placeholder={preset.needsKey ? "Paste your key" : ""}
            value={stored.apiKey ?? ""}
            onChange={(e) => patch({ apiKey: e.target.value })}
          />
          <Text as="label" size="1" color="gray">
            <Flex gap="2" align="center">
              <Checkbox
                size="1"
                checked={settings.rememberKeys}
                onCheckedChange={(v) => setSettings((s) => ({ ...s, rememberKeys: v === true }))}
              />
              Remember on this device (stored unencrypted)
            </Flex>
          </Text>
        </Field>

        <Field label="Model">
          {models.length > 0 && !typeModel ? (
            <SearchSelect<ModelInfo>
              aria-label="Model"
              items={models}
              getKey={(m) => m.id}
              value={stored.model || null}
              selectedItem={selected}
              onChange={(id) => id && patch({ model: id })}
              searchText={(m) => `${m.id} ${m.name ?? ""}`}
              searchPlaceholder="Search models"
              placeholder="Choose a model"
              rowHeight={46}
              renderItem={(m) => <ModelRow model={m} />}
              renderValue={(m) =>
                m && (
                  <Text size="2" truncate>
                    {m.name ?? m.id}
                  </Text>
                )
              }
            />
          ) : (
            <TextField.Root
              size="2"
              value={stored.model}
              placeholder="Model id, e.g., gpt-5"
              onChange={(e) => patch({ model: e.target.value })}
            />
          )}
          <ModelStatus list={modelList} selected={models.find((m) => m.id === stored.model)} />
          {models.length > 0 && (
            <Button size="1" variant="ghost" color="gray" style={{ alignSelf: "flex-start" }} onClick={() => setTypeModel((t) => !t)}>
              {typeModel ? "Choose from the list" : "Enter a model id instead"}
            </Button>
          )}
        </Field>
      </Flex>
    </Card>
  );
}

function ModelRow({ model }: { model: ModelInfo }) {
  const facts = describeModel(model);
  return (
    <Flex direction="column" justify="center" style={{ minWidth: 0, height: "100%" }}>
      <Text size="2" truncate>
        {model.name ?? model.id}
      </Text>
      <Text size="1" color="gray" truncate>
        {[model.name ? model.id : undefined, facts].filter(Boolean).join(" · ")}
      </Text>
    </Flex>
  );
}

function ModelStatus({ list, selected }: { list: ModelList; selected?: ModelInfo }) {
  if (list.state === "loading") {
    return (
      <Flex align="center" gap="1">
        <Spinner size="1" />
        <Text size="1" color="gray">
          Checking the key and loading the models
        </Text>
      </Flex>
    );
  }
  if (list.state === "error") {
    return (
      <Text size="1" color="red">
        {list.message}
      </Text>
    );
  }
  if (list.state === "ok") {
    const facts = selected && describeModel(selected);
    return (
      <Text size="1" color="gray">
        {facts || `The key works; ${list.models.length} models are available.`}
      </Text>
    );
  }
  return null;
}

function ChatSteps({
  pending,
  first,
  onAnswer,
  onCancel,
}: {
  pending: Outgoing;
  first: boolean;
  onAnswer: (answer: string) => void;
  onCancel: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [show, setShow] = useState(false);
  const [answer, setAnswer] = useState("");
  const text = first ? `${SYSTEM_PROMPT}\n\n---\n\n${pending.content}` : pending.content;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setShow(true);
    }
  };
  const pasteClipboard = async () => {
    try {
      setAnswer(await navigator.clipboard.readText());
    } catch {
      // Reading the clipboard needs a permission; pasting into the field works without one.
    }
  };

  return (
    <Flex direction="column" gap="3">
      <Step n={1} title={first ? "Copy the prompt and send it in a new chat" : "Copy this message and send it in the same chat"}>
        <Flex gap="2" align="center">
          <Button size="2" variant={copied ? "soft" : "solid"} onClick={() => void copy()}>
            {copied ? <PiCheck /> : <PiClipboardText />}
            {copied ? "Copied" : first ? "Copy prompt" : "Copy message"}
          </Button>
          <Text size="1" color="gray">
            {approxTokens(text)}
          </Text>
          <Box style={{ flex: 1 }} />
          <Button size="1" variant="ghost" color="gray" onClick={() => setShow((s) => !s)}>
            {show ? "Hide text" : "Show text"}
          </Button>
        </Flex>
        {show && (
          <TextArea
            size="1"
            readOnly
            value={text}
            rows={5}
            onFocus={(ev) => ev.currentTarget.select()}
            style={{ fontFamily: "var(--code-font-family)", fontSize: 11 }}
          />
        )}
      </Step>
      <Step n={2} title="Copy the whole answer of the chat and paste it here">
        <TextArea
          size="1"
          rows={3}
          placeholder="Paste the answer here"
          value={answer}
          onChange={(ev) => setAnswer(ev.target.value)}
          style={{ fontFamily: "var(--code-font-family)", fontSize: 11 }}
        />
        <Flex gap="2" align="center">
          <Button size="1" variant="ghost" color="gray" onClick={onCancel}>
            Cancel
          </Button>
          <Box style={{ flex: 1 }} />
          <Button size="1" variant="soft" color="gray" onClick={() => void pasteClipboard()}>
            Paste from clipboard
          </Button>
          <Button size="2" disabled={!answer.trim()} onClick={() => onAnswer(answer)}>
            Use answer
          </Button>
        </Flex>
      </Step>
    </Flex>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <Flex gap="2">
      <Flex
        align="center"
        justify="center"
        style={{
          flexShrink: 0,
          width: 20,
          height: 20,
          borderRadius: "50%",
          background: "var(--accent-a4)",
          color: "var(--accent-11)",
          fontSize: 11,
          fontWeight: 600,
        }}
      >
        {n}
      </Flex>
      <Flex direction="column" gap="2" style={{ flex: 1, minWidth: 0 }}>
        <Text size="2" weight="medium">
          {title}
        </Text>
        {children}
      </Flex>
    </Flex>
  );
}

function YouBubble({ text }: { text: string }) {
  return (
    <Flex justify="end">
      <Text
        size="2"
        style={{
          background: "var(--accent-a3)",
          borderRadius: "var(--radius-4)",
          padding: "6px 10px",
          maxWidth: "85%",
          whiteSpace: "pre-wrap",
        }}
      >
        {text}
      </Text>
    </Flex>
  );
}

function Note({ text, tone }: { text: string; tone: "info" | "error" | "success" }) {
  const color = tone === "error" ? "red" : tone === "success" ? "green" : "gray";
  const Icon = tone === "error" ? PiWarningCircle : tone === "success" ? PiCheckCircle : PiInfo;
  return (
    <Flex gap="2" align="start">
      <Text color={color} style={{ marginTop: 2 }}>
        <Icon />
      </Text>
      <Text size="1" color={color} style={{ whiteSpace: "pre-wrap" }}>
        {text}
      </Text>
    </Flex>
  );
}

function VersionCard({ version: v, onCanvas, onRestore }: { version: Version; onCanvas: boolean; onRestore: () => void }) {
  const [open, setOpen] = useState(false);
  const details = v.issues.length > 0 || !!v.counts;
  return (
    <Card size="1" style={onCanvas ? { boxShadow: "0 0 0 1px var(--accent-8)" } : undefined}>
      <Flex direction="column" gap="2">
        <Flex align="center" gap="2">
          <Flex direction="column" style={{ flex: 1, minWidth: 0 }}>
            <Text size="2" weight="medium">
              {v.origin === "before" ? "Your blueprint" : `Version ${v.n}`}
            </Text>
            <Text size="1" color="gray">
              {blueprintSize(v.blueprint)}
            </Text>
          </Flex>
          {onCanvas ? (
            <Badge size="1" variant="soft">
              On canvas
            </Badge>
          ) : (
            <Button size="1" variant="soft" color="gray" onClick={onRestore}>
              Restore
            </Button>
          )}
        </Flex>
        <Flex align="center" gap="2">
          {v.status === "checking" && (
            <Flex align="center" gap="1">
              <Spinner size="1" />
              <Text size="1" color="gray">
                Checking
              </Text>
            </Flex>
          )}
          {v.status === "valid" && (
            <Badge size="1" color="green" variant="soft">
              <PiCheckCircle /> Valid
            </Badge>
          )}
          {v.status === "issues" && (
            <Badge size="1" color="red" variant="soft">
              <PiWarningCircle /> {v.issues.length} issue{v.issues.length === 1 ? "" : "s"}
            </Badge>
          )}
          {v.counts && (
            <Badge size="1" color="gray" variant="soft">
              Counts sent
            </Badge>
          )}
          <Box style={{ flex: 1 }} />
          {details && (
            <Button size="1" variant="ghost" color="gray" onClick={() => setOpen((o) => !o)}>
              {open ? <PiCaretDown /> : <PiCaretRight />} Details
            </Button>
          )}
        </Flex>
        {open && v.issues.length > 0 && (
          <Text size="1" color="red" style={{ whiteSpace: "pre-wrap" }}>
            {v.issues.map((i) => `- ${i}`).join("\n")}
          </Text>
        )}
        {open && v.counts && (
          <Text size="1" color="gray" style={{ whiteSpace: "pre-wrap" }}>
            {v.counts}
          </Text>
        )}
      </Flex>
    </Card>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <Flex direction="column" gap="1">
      <Flex justify="between" align="baseline" gap="2">
        <Text size="1" weight="medium">
          {label}
        </Text>
        {hint && (
          <Text size="1" color="gray" truncate>
            {hint}
          </Text>
        )}
      </Flex>
      {children}
    </Flex>
  );
}
