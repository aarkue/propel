import { describe, expect, it } from "vitest";
import { droppedEntries } from "./dnd";

/** Just the parts of a drop `droppedEntries` reads. */
function drop(data: Record<string, string>, names: string[] = []): DataTransfer {
  const files = names.map((n) => new File([""], n));
  return { getData: (t: string) => data[t] ?? "", files } as unknown as DataTransfer;
}

// What WebKitGTK showed for a four-file drop: no `File`s, an empty uri-list, the first path in html.
const webkitGtkDrop = () => drop({ "text/uri-list": "", "text/html": '<a style="x">file:///data/a.csv</a>' });
const native = (paths: string[]) => async () => paths;

describe("droppedEntries", () => {
  it("takes every path from the native drop when it covers what the page saw", async () => {
    const entries = await droppedEntries(webkitGtkDrop(), true, native(["/data/a.csv", "/data/b.csv"]));
    expect(entries).toEqual([{ path: "/data/a.csv" }, { path: "/data/b.csv" }]);
  });

  it("ignores a native list from some other drop", async () => {
    const entries = await droppedEntries(webkitGtkDrop(), true, native(["/old/x.csv"]));
    expect(entries).toEqual([{ path: "/data/a.csv" }]);
  });

  it("drains the native list even when it goes unused", async () => {
    let taken = 0;
    const take = async () => {
      taken++;
      return [];
    };
    await droppedEntries(drop({}, ["a.csv"]), true, take);
    expect(taken).toBe(1);
  });

  it("uses `File`s when paths are not used, even if the drop carries some (Firefox)", async () => {
    const dt = drop({ "text/uri-list": "file:///data/a.csv" }, ["a.csv", "b.csv"]);
    const entries = await droppedEntries(dt, false, native(["/data/a.csv"]));
    expect(entries.map((e) => e.file?.name)).toEqual(["a.csv", "b.csv"]);
  });

  it("uses `File`s when the drop carries no path (Chromium, WebView2)", async () => {
    const entries = await droppedEntries(drop({}, ["a.csv", "b.csv"]), true);
    expect(entries.map((e) => e.file?.name)).toEqual(["a.csv", "b.csv"]);
  });
});
