import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import {
  EXPERT_IMPORT_FORMATS,
  EXPERT_IMPORT_KINDS,
  useArtifacts,
  useDatasets,
  usePreferences,
} from "../stores";
import type { ItemKindInfo } from "@r4pm/client";
import { freshId } from "@r4pm/components/extraction-blueprint";
import { backend } from "../backends";
import { addPanelToDockview } from "../panels/registry";
import {
  candidateKinds,
  importFileAsSource,
  formatsForKind,
  TABULAR_SOURCE_KIND,
  type ImportCandidate,
  importFileAs,
} from "../data-import";
import { candidateByContent, kindName, SNIFF_BYTES } from "../file-kind";
import { connectionStringForPath, isExtractionSource, isExtractionSourceFile } from "../extraction-sources";
import { IO_KINDS, ioKindByName } from "../io-kinds";
import { isModelKind, openModel } from "../models";
import { openArtifact } from "../panels/open-artifact";
import { loadArtifactCached } from "../persistence/session";
import { useRelink } from "../stores/relink";
import { baseName, type DroppedEntry, droppedEntries } from "./dnd";
import { GlobalDropOverlay } from "./GlobalDropOverlay";
import { ImportContext } from "./import-context";
import { KindPickerDialog } from "./KindPickerDialog";

/** Slugify a filename into a filesystem-friendly id base. */
function slugifyFilename(filename: string, fallback: string): string {
  return (
    filename
      .replace(/\.[^.]*$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback
  );
}

/** First id of `base`, `base-2`, `base-3`, ... not already in `taken`. */
function firstFreeId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** Derive a unique, filesystem-friendly artifact id from a filename, avoiding ids already in use. */
async function uniqueArtifactId(filename: string): Promise<string> {
  const taken = new Set((await backend.listArtifacts()).map((a) => a.id));
  return firstFreeId(slugifyFilename(filename, "artifact"), taken);
}

/** Derive a unique registry-object id from a filename, avoiding ids already loaded. */
async function uniqueDatasetId(filename: string): Promise<string> {
  const taken = new Set((await backend.listObjects()).map((o) => o.id));
  return firstFreeId(slugifyFilename(filename, "dataset"), taken);
}

const entryName = (e: DroppedEntry) => (e.path !== undefined ? baseName(e.path) : e.file.name);

/** Each route has its own reach: a path goes through `dbcon`, a `File`'s bytes through the
 *  registry. */
const canBeSource = (e: DroppedEntry) =>
  e.path !== undefined ? isExtractionSource(baseName(e.path)) : isExtractionSourceFile(e.file.name);

/** Owns all import surfaces: hidden file input, window-wide drop zone (+ overlay), disambiguation picker. Generic over kinds. */
export function ImportProvider({ children }: { children: ReactNode }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingKind = useRef<ItemKindInfo | null>(null);
  const [dragging, setDragging] = useState(false);
  // A drop with an ambiguous extension needs disambiguation, asked once for all of a drop's files
  // that share the question. Each is an in-memory `File` (web / Windows) or a native `path`
  // (desktop WebKit, OS file association). `candidates` are the dataset kinds all of them can be.
  const [picker, setPicker] = useState<{ entries: DroppedEntry[]; candidates: ImportCandidate[] } | null>(
    null,
  );

  const showExpertKinds = usePreferences((s) => s.showExpertKinds);

  const kindsQuery = useQuery({
    queryKey: ["item-kinds"],
    queryFn: () => backend.listItemKinds(),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const importableKinds = useMemo<ItemKindInfo[]>(() => {
    const registry = (kindsQuery.data ?? [])
      .filter((k) => k.import_formats.length > 0)
      // `TabularSource` is never a dataset: it has no viewer or export format, and its own
      // affordance is the picker's "As a data source" column, not the Import menu.
      .filter((k) => k.kind !== TABULAR_SOURCE_KIND)
      // Hide advanced/internal kinds (raw OCEL, IndexLinkedOCEL, activity projection) unless the expert toggle is on.
      .filter((k) => showExpertKinds || !EXPERT_IMPORT_KINDS.includes(k.kind))
      // Also drop per-kind expert formats (e.g. EventLog's `.json`).
      .map((k) => {
        const hidden = showExpertKinds ? undefined : EXPERT_IMPORT_FORMATS[k.kind];
        if (!hidden) return k;
        return { ...k, import_formats: k.import_formats.filter((f) => !hidden.includes(f.extension)) };
      })
      .filter((k) => k.import_formats.length > 0);
    // Also include io-kinds (non-registry, codec-backed) in the same menu/classification as `ItemKindInfo`.
    const io: ItemKindInfo[] = IO_KINDS.map((k) => ({
      kind: k.kind,
      import_formats: k.import_formats,
      export_formats: k.export_formats,
      convertible_to: [],
    }));
    return [...registry, ...io];
  }, [kindsQuery.data, showExpertKinds]);

  const runImport = useCallback((file: File, kind: string, ext: string) => {
    // Import toasts + dataset refresh are driven by the engine's `import-*` / `objects-changed`
    // events (see <EngineEvents />); here we only kick off the load and set an initial label.
    void (async () => {
      // io-kinds (e.g. PetriNet/PNML) are engine-stored artifacts, not registry items: load the
      // bytes into the artifact store, then fetch the value to open it in a viewer.
      const io = ioKindByName(kind);
      if (io) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const id = await uniqueArtifactId(file.name);
          await loadArtifactCached(backend, { id, kind: io.kind, format: ext, label: file.name }, bytes);
          const value = await backend.getArtifact(id);
          openArtifact(io.kind, value);
        } catch (e) {
          toast.error(`Failed to import "${file.name}": ${String(e)}`);
        }
        return;
      }
      let d: Awaited<ReturnType<typeof importFileAs>>;
      try {
        d = await importFileAs(backend, file, kind, ext);
      } catch {
        // Engine parse errors surface via the `import-failed` event; pre-engine (file-read) errors
        // are rare and only logged by the backend call.
        return;
      }
      useDatasets.getState().addDataset(d);
      if (isModelKind(d.kind))
        await openModel(d.id, d.kind).catch((e) =>
          toast.error(`Could not open ${d.label ?? d.id}: ${String(e)}`),
        );
    })();
  }, []);

  /**
   * Open one blueprint panel with every entry as a source: a native path is opened where it lies
   * (`dbcon`), a `File` without one has its bytes imported and is read from the registry.
   */
  const openAsSources = useCallback((entries: DroppedEntry[]) => {
    void (async () => {
      const connections: Record<string, string> = {};
      const add = (sourceId: string, connection: string) => {
        const taken = Object.keys(connections);
        connections[taken.includes(sourceId) ? freshId(sourceId, taken) : sourceId] = connection;
      };
      for (const { path, file } of entries) {
        if (path !== undefined) {
          const connection = connectionStringForPath(path);
          if (connection) add(baseName(path).replace(/\.[^.]*$/, "") || "source", connection);
          continue;
        }
        try {
          const { sourceId, connection } = await importFileAsSource(backend, file);
          add(sourceId, connection);
        } catch (e) {
          toast.error(`Could not read "${file.name}": ${String(e)}`);
        }
      }
      if (Object.keys(connections).length > 0) {
        addPanelToDockview("extraction-blueprint", undefined, { connections });
      }
    })();
  }, []);

  const handleDroppedFile = useCallback(
    (file: File) => {
      const cands = candidateKinds(importableKinds, file.name);
      // The bytes route reads every format a `TabularSource` stores -- csv and parquet as well as
      // the SQLite family -- so a dropped file of any of them can be opened as a data source.
      const asSource = isExtractionSourceFile(file.name);
      if (cands.length === 0 && !asSource) {
        toast.error(
          isExtractionSource(file.name)
            ? `"${file.name}" can only be opened from a file path, which a browser drop does not carry.`
            : `Unsupported file "${file.name}".`,
        );
        return;
      }
      if (cands.length === 0 && asSource) {
        openAsSources([{ file }]);
        return;
      }
      if (cands.length === 1 && !asSource) {
        runImport(file, cands[0].kind, cands[0].ext);
        return;
      }
      const ask = () => setPicker({ entries: [{ file }], candidates: cands });
      if (asSource) return ask();
      void candidateByContent(cands, async () => ({
        text: await file.slice(0, SNIFF_BYTES).text(),
        complete: file.size <= SNIFF_BYTES,
      })).then((c) => (c ? runImport(file, c.kind, c.ext) : ask()));
    },
    [importableKinds, runImport, openAsSources],
  );

  // Native path-import (desktop): dispatch by kind. io-kind -> engine artifact store + viewer;
  // registry kind -> engine object store + dataset chip. No file bytes cross the JS boundary.
  const importPath = useCallback(async (kind: string, path: string) => {
    const filename = path.split(/[\\/]/).pop() ?? path;
    const io = ioKindByName(kind);
    try {
      if (io) {
        const id = await uniqueArtifactId(filename);
        await backend.loadArtifactPath?.(id, io.kind, path);
        // Record the path so a project can reference the file (no byte duplication on desktop).
        useArtifacts.getState().addArtifact({ id, kind: io.kind, label: filename, path });
        const value = await backend.getArtifact(id);
        openArtifact(io.kind, value);
      } else {
        const id = await uniqueDatasetId(filename);
        await backend.loadItemPath?.(id, kind, path);
        useDatasets.getState().addDataset({ id, kind, label: filename, path });
        if (isModelKind(kind)) await openModel(id, kind);
      }
    } catch (e) {
      toast.error(`Failed to import "${filename}": ${String(e)}`);
    }
  }, []);

  // A native path (dropped on desktop, or passed by an OS file association): classify by filename,
  // then import directly from the path (no bytes through JS) or disambiguate via the picker.
  const handleDroppedPath = useCallback(
    (path: string) => {
      const name = path.split(/[\\/]/).pop() ?? path;
      const cands = candidateKinds(importableKinds, name);
      // A `.sqlite`/`.csv`/`.parquet` is legitimately both a finished log and the data one is
      // built from, and nothing in the filename says which. Ask, rather than pick.
      const asSource = isExtractionSource(name);
      if (cands.length === 0 && !asSource) {
        toast.error(`Unsupported file "${name}".`);
        return;
      }
      if (cands.length === 1 && !asSource) {
        void importPath(cands[0].kind, path);
        return;
      }
      if (cands.length === 0 && asSource) {
        openAsSources([{ path }]);
        return;
      }
      const ask = () => setPicker({ entries: [{ path }], candidates: cands });
      const readHead = backend.readFileHead;
      if (asSource || !readHead) return ask();
      void candidateByContent(cands, () => readHead(path, SNIFF_BYTES)).then((c) =>
        c ? importPath(c.kind, path) : ask(),
      );
    },
    [importableKinds, importPath, openAsSources],
  );

  /**
   * A drop's files, each handled as on its own, except those that can be data sources: dropping a
   * folder's CSVs is one extraction, so they open together in one blueprint, and where they could
   * also be datasets the picker asks once for all of them.
   */
  const handleDroppedEntries = useCallback(
    (entries: DroppedEntry[]) => {
      const group = entries.filter(canBeSource);
      for (const { path, file } of group.length < 2 ? entries : entries.filter((e) => !canBeSource(e))) {
        if (path !== undefined) handleDroppedPath(path);
        else handleDroppedFile(file);
      }
      if (group.length < 2) return;
      const perEntry = group.map((e) => candidateKinds(importableKinds, entryName(e)));
      const shared = perEntry[0].filter((c) => perEntry.every((cs) => cs.some((o) => o.kind === c.kind)));
      // No dataset kind fits them all, so being sources together is the only choice left.
      if (shared.length === 0) return openAsSources(group);
      setPicker({ entries: group, candidates: shared });
    },
    [importableKinds, handleDroppedPath, handleDroppedFile, openAsSources],
  );

  const importKind = useCallback(
    async (kind: ItemKindInfo) => {
      // Desktop: native OS dialog + native path read (no bytes through JS).
      if (backend.pickFiles) {
        const exts = kind.import_formats.map((f) => f.extension);
        const paths = await backend.pickFiles({ filters: [{ name: kindName(kind.kind), extensions: exts }] });
        if (!paths?.length) return;
        for (const path of paths) await importPath(kind.kind, path);
        return;
      }
      // Web fallback: the hidden <input> flow.
      pendingKind.current = kind;
      const input = fileInputRef.current;
      if (!input) return;
      input.accept = kind.import_formats.map((f) => `.${f.extension}`).join(",");
      input.click();
    },
    [importPath],
  );

  const openFile = useCallback(async () => {
    const exts = [...new Set(importableKinds.flatMap((k) => k.import_formats.map((f) => f.extension)))];
    if (backend.pickFiles) {
      const paths = await backend.pickFiles({ filters: [{ name: "Logs and models", extensions: exts }] });
      for (const path of paths ?? []) handleDroppedPath(path);
      return;
    }
    pendingKind.current = null;
    const input = fileInputRef.current;
    if (!input) return;
    input.accept = exts.map((e) => `.${e}`).join(",");
    input.click();
  }, [importableKinds, handleDroppedPath]);

  const onFileChosen = (file: File | undefined) => {
    if (!file) return;
    const kind = pendingKind.current;
    pendingKind.current = null;
    if (!kind) return handleDroppedFile(file);
    const fmt = formatsForKind(kind, file.name)[0];
    if (!fmt) {
      const exts = kind.import_formats.map((f) => `.${f.extension}`).join(", ");
      toast.error(`"${file.name}" is not a ${kindName(kind.kind)} file (expected ${exts}).`);
      return;
    }
    runImport(file, kind.kind, fmt.ext);
  };

  useEffect(() => {
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const onDesktop = !!(backend.loadItemPath || backend.loadArtifactPath);
    // A drag that started in the page (a dockview tab, a list row) is never a file. Its types alone
    // do not tell: WebView2 can deliver dockview's empty text/plain payload as no types at all.
    let inAppDrag = false;
    const onDragStart = () => {
      inAppDrag = true;
    };
    // `dragend` fires at the drag's source, so it never reaches the window when that node is
    // removed mid-drag; drop and the next pointerdown reset too, or file drops would stay ignored.
    const onDragEnd = () => {
      inAppDrag = false;
    };
    // Dockview tab drags carry text/plain, ours application/x-r4pm-*; desktop WebKit strips all
    // types on a native file drop, so empty types count as a file only on desktop.
    const looksLikeFile = (dt: DataTransfer | null) => {
      if (!dt || inAppDrag) return false;
      const types = Array.from(dt.types);
      if (types.some((t) => t.startsWith("application/x-r4pm"))) return false;
      return (
        types.includes("Files") ||
        types.includes("text/uri-list") ||
        types.includes("text/html") ||
        (onDesktop && types.length === 0)
      );
    };
    // While the relink dialog is open, its per-row drop zones own the drop; stand down here.
    const relinkOpen = () => useRelink.getState().missing.length > 0;
    // An open extraction-blueprint canvas owns drops over itself too, resolving a dropped file
    // straight into a new source on the existing blueprint rather than this window-wide handler.
    const overBlueprintDropTarget = (e: DragEvent) =>
      e.target instanceof Element && !!e.target.closest("[data-blueprint-drop-target]");
    const onEnter = (e: Event) => {
      const de = e as DragEvent;
      const dt = de.dataTransfer;
      if (relinkOpen()) return;
      if (overBlueprintDropTarget(de)) {
        if (clearTimer) clearTimeout(clearTimer);
        setDragging(false);
        return;
      }
      if (!looksLikeFile(dt)) return;
      e.preventDefault();
      if (clearTimer) clearTimeout(clearTimer);
      setDragging(true);
    };
    const onOver = (e: Event) => {
      const de = e as DragEvent;
      const dt = de.dataTransfer;
      if (relinkOpen()) return;
      if (overBlueprintDropTarget(de)) {
        if (clearTimer) clearTimeout(clearTimer);
        setDragging(false);
        return;
      }
      if (!looksLikeFile(dt)) return;
      // Required or `drop` never fires; also stops WebKit from navigating to the dropped file://.
      e.preventDefault();
      if (dt) dt.dropEffect = "copy";
      if (clearTimer) clearTimeout(clearTimer);
      setDragging(true);
    };
    const onLeave = () => {
      if (clearTimer) clearTimeout(clearTimer);
      clearTimer = setTimeout(() => setDragging(false), 120);
    };
    const onDrop = (e: Event) => {
      const de = e as DragEvent;
      const dt = de.dataTransfer;
      const file = looksLikeFile(dt);
      inAppDrag = false;
      if (relinkOpen() || overBlueprintDropTarget(de)) return;
      if (!file) return;
      e.preventDefault();
      setDragging(false);

      // On desktop prefer the native path: efficient (no bytes through IPC) and reliable. WebKitGTK
      // can present a placeholder-named File, so the path is the trustworthy source.
      const types = Array.from(dt?.types ?? []);
      void droppedEntries(dt, onDesktop, backend.takeDroppedPaths).then((entries) => {
        handleDroppedEntries(entries);
        if (entries.length === 0 && (types.includes("Files") || types.includes("text/uri-list"))) {
          toast.error("Drop received but no files were attached.");
        }
      });
    };
    const opts: AddEventListenerOptions = { capture: true };
    window.addEventListener("dragstart", onDragStart, opts);
    window.addEventListener("dragend", onDragEnd, opts);
    window.addEventListener("pointerdown", onDragEnd, opts);
    window.addEventListener("dragenter", onEnter, opts);
    window.addEventListener("dragover", onOver, opts);
    window.addEventListener("dragleave", onLeave, opts);
    window.addEventListener("drop", onDrop, opts);
    return () => {
      window.removeEventListener("dragstart", onDragStart, opts);
      window.removeEventListener("dragend", onDragEnd, opts);
      window.removeEventListener("pointerdown", onDragEnd, opts);
      window.removeEventListener("dragenter", onEnter, opts);
      window.removeEventListener("dragover", onOver, opts);
      window.removeEventListener("dragleave", onLeave, opts);
      window.removeEventListener("drop", onDrop, opts);
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, [handleDroppedEntries]);

  // OS file association: import launch paths once the kind registry is loaded; macOS may deliver
  // files after startup, so also re-drain on the engine's `initial-files-changed` event.
  const initialFilesDone = useRef(false);
  useEffect(() => {
    if (!kindsQuery.isSuccess || !backend.getInitialFiles) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const drain = async () => {
      try {
        const paths = await backend.getInitialFiles?.();
        if (cancelled) return;
        for (const p of paths ?? []) handleDroppedPath(p);
      } catch (e) {
        toast.error(`Failed to open file: ${String(e)}`);
      }
    };
    if (!initialFilesDone.current) {
      initialFilesDone.current = true;
      void drain();
    }
    const reg = backend.registerListener?.("initial-files-changed", () => {
      void drain();
    });
    void reg?.then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [kindsQuery.isSuccess, handleDroppedPath]);

  return (
    <ImportContext.Provider value={{ importableKinds, importKind, openFile }}>
      {children}
      <input
        ref={fileInputRef}
        type="file"
        data-testid="import-file"
        style={{ display: "none" }}
        onChange={(e) => {
          onFileChosen(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {dragging && <GlobalDropOverlay />}
      <KindPickerDialog
        filename={picker ? entryName(picker.entries[0]) : null}
        count={picker?.entries.length}
        candidates={picker?.candidates ?? []}
        onPickSource={
          picker?.entries.every(canBeSource)
            ? () => {
                openAsSources(picker.entries);
                setPicker(null);
              }
            : undefined
        }
        onPick={(c) => {
          for (const entry of picker?.entries ?? []) {
            // The kind is shared, its format is each file's own.
            const own = candidateKinds(importableKinds, entryName(entry)).find((o) => o.kind === c.kind);
            if (!own) continue;
            if (entry.path !== undefined) void importPath(own.kind, entry.path);
            else runImport(entry.file, own.kind, own.ext);
          }
          setPicker(null);
        }}
        onCancel={() => setPicker(null)}
      />
    </ImportContext.Provider>
  );
}
