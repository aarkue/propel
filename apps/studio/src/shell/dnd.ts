/** `file:///data/x.sqlite` -> `/data/x.sqlite`; null for anything that is not a `file://` URI. */
export function fileUriToPath(uri: string): string | null {
  if (!uri.startsWith("file://")) return null;
  try {
    const u = new URL(uri);
    let p = decodeURIComponent(u.pathname);
    // Windows: `file:///C:/x` -> pathname `/C:/x`; strip the leading slash.
    if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
    return p;
  } catch {
    return null;
  }
}

/** Tauri's WebKit may strip dropped `File` bytes; the real paths arrive as text/uri-list, file:// anchors in text/html, or plain text. */
export function extractPathsFromDataTransfer(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  const out: string[] = [];
  const uriList = dt.getData("text/uri-list");
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const p = fileUriToPath(trimmed);
      if (p) out.push(p);
    }
  }
  if (out.length === 0) {
    const html = dt.getData("text/html");
    if (html) {
      // WebKitGTK wraps a dropped file as `<a ...>file:///path</a>` (URL as anchor text), so the
      // match must stop at `<` and `>`, not only `>`.
      for (const m of html.matchAll(/file:\/\/[^\s"'<>]+/gi)) {
        const p = fileUriToPath(m[0]);
        if (p) out.push(p);
      }
    }
  }
  if (out.length === 0) {
    // Some WebKitGTK builds expose the dropped path only as text/plain.
    const plain = dt.getData("text/plain").trim();
    if (plain.startsWith("file://")) {
      const p = fileUriToPath(plain);
      if (p) out.push(p);
    } else if (plain.startsWith("/") && !plain.includes("\n")) {
      out.push(plain);
    }
  }
  return out;
}

/** Empty on Tauri's WebKit, where paths are used instead. */
export function filesOf(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  if (dt.files && dt.files.length > 0) return Array.from(dt.files);
  if (dt.items)
    return Array.from(dt.items)
      .filter((it) => it.kind === "file")
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
  return [];
}

/** The last component of a path, either separator. */
export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** One dropped file: a native path, or a `File` where no path is known or paths are not used. */
export type DroppedEntry = { path: string; file?: undefined } | { file: File; path?: undefined };

/**
 * One entry per dropped file, by path where `usePaths` (a backend sharing the user's filesystem)
 * and one is known, else by `File`. Reads `dt` before its first `await`, since the browser empties
 * it once the drop event returns. The page alone may see only part of a drop: WebKitGTK gives it
 * the first path of a multi-file drop and no `File`s, so where the backend records the native drop
 * (`takeNativePaths`) and that list covers what the page saw, the native list wins.
 */
export async function droppedEntries(
  dt: DataTransfer | null,
  usePaths: boolean,
  takeNativePaths?: () => Promise<string[]>,
): Promise<DroppedEntry[]> {
  const paths = usePaths ? extractPathsFromDataTransfer(dt) : [];
  const files = filesOf(dt);
  // Taken on every drop, so a recorded list never outlives the drop it came from.
  const native = usePaths && takeNativePaths ? await takeNativePaths().catch(() => []) : [];
  if (paths.length > 0 && paths.every((p) => native.includes(p))) return native.map((path) => ({ path }));
  if (paths.length > 0) return paths.map((path) => ({ path }));
  return files.map((file) => ({ file }));
}
