import {
  type ArtifactInfo,
  type BackendContext,
  type CallBinding,
  type CallOptions,
  createJobRunner,
  type FunctionMeta,
  type ItemKindInfo,
  type JobUpdate,
  type LoadedObject,
} from "@r4pm/client";

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Desktop backend: the engine runs in the tauri process.
 * Calls `#[tauri::command]`s via `invoke`.
 * The command names + arg shapes match `engine/app/src/lib.rs`.
 */
export function createTauriBackend(): BackendContext {
  let invokeP: Promise<InvokeFn> | null = null;
  const invoke = async (): Promise<InvokeFn> => {
    // Import lazily.
    if (!invokeP) invokeP = import("@tauri-apps/api/core").then((m) => m.invoke as InvokeFn);
    return invokeP;
  };

  async function registerListener<T>(event: string, listener: (data: T) => void) {
    // Import lazily.
    const { listen } = await import("@tauri-apps/api/event");
    return listen<T>(event, (e) => listener(e.payload));
  }

  const cancelJob = async (job: string) => (await invoke())<void>("cancel_job", { job });

  const runJob = createJobRunner({
    listen: (handler) => registerListener<JobUpdate>("job-update", handler),
    cancel: cancelJob,
  });

  const callBinding = ((id: string, args: unknown, opts?: CallOptions): Promise<unknown> =>
    runJob(opts, async (job) =>
      (await invoke())("execute_binding", {
        functionId: id,
        args,
        outputName: opts?.outputName,
        job,
      }),
    )) as CallBinding;

  return {
    kind: "tauri",
    ready: Promise.resolve(),
    callBinding,
    async listObjects() {
      return (await invoke())<LoadedObject[]>("get_all_objects_with_type");
    },
    async listFunctions() {
      return (await invoke())<FunctionMeta[]>("list_functions");
    },
    async listItemKinds() {
      return (await invoke())<ItemKindInfo[]>("get_all_item_kinds");
    },
    async loadItem(id, kind, data, format) {
      await (await invoke())("load_item_bytes", {
        id,
        itemKind: kind,
        data: Array.from(data),
        format,
      });
    },
    async exportObject(name, format) {
      // The command returns a `tauri::ipc::Response`, so the bytes arrive as an ArrayBuffer
      // rather than as a JSON array of integers -- which for an exported log meant several
      // times the payload, built and parsed one number at a time.
      const buf = await (await invoke())<ArrayBuffer>("export_object", { name, format });
      return new Uint8Array(buf);
    },
    async exportObjectToPath(name, format, path) {
      await (await invoke())("export_object_to_path", { name, format, path });
    },
    async unloadObject(name) {
      await (await invoke())("unload_object", { name });
    },
    async setLabel(id, label) {
      await (await invoke())("set_object_label", { id, label });
    },
    async loadArtifactBytes(id, kind, data, format) {
      await (await invoke())("load_artifact_bytes", {
        id,
        kind,
        data: Array.from(data),
        format,
      });
    },
    async listArtifacts() {
      return (await invoke())<ArtifactInfo[]>("list_artifacts");
    },
    async getArtifact(id) {
      return (await invoke())<unknown>("get_artifact", { id });
    },
    async unloadArtifact(id) {
      await (await invoke())("unload_artifact", { id });
    },
    async exportArtifact(id, format) {
      const arr = await (await invoke())<number[]>("export_artifact", { id, format });
      return new Uint8Array(arr);
    },
    async pickFiles(opts) {
      // Import lazily.
      const { open } = await import("@tauri-apps/plugin-dialog");
      const res = await open({ multiple: opts.multiple ?? false, filters: opts.filters });
      if (res == null) return null;
      return Array.isArray(res) ? res : [res];
    },
    async loadArtifactPath(id, kind, path) {
      await (await invoke())("load_artifact_path", { id, kind, path });
    },
    async loadItemPath(id, kind, path) {
      await (await invoke())("load_item_path", { id, itemKind: kind, path });
    },
    async readFileHead(path, maxBytes) {
      return (await invoke())<{ text: string; complete: boolean }>("read_file_head", { path, maxBytes });
    },
    async getInitialFiles() {
      return (await invoke())<string[]>("get_initial_files");
    },
    async takeDroppedPaths() {
      return (await invoke())<string[]>("take_dropped_paths");
    },
    async saveBytes(data, filename) {
      await (await invoke())("save_bytes", { data: Array.from(data), filename });
    },
    registerListener,
    cancelJob,
  };
}
