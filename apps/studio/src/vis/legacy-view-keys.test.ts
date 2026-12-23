import { describe, expect, it } from "vitest";
import { renameLegacyViewKeys } from "./legacy-view-keys";

describe("renameLegacyViewKeys", () => {
  it.each([
    ["workload.group", "group", "resource"],
    ["ocpnAnimation.tab", "tab", "conformance"],
    ["violations.show", "show", "violated"],
    ["variantIdx", "variant", 3],
    ["prefixTree.color", "colorBy", "elapsed"],
  ])("renames %s to %s", (old, next, value) => {
    expect(renameLegacyViewKeys({ [old]: value, other: 1 })).toEqual({ [next]: value, other: 1 });
  });

  it("keeps the current key when both are present", () => {
    expect(renameLegacyViewKeys({ variantIdx: 1, variant: 2 })).toEqual({ variant: 2 });
    expect(renameLegacyViewKeys({ tab: "replay", "ocpnAnimation.tab": "conformance" })).toEqual({
      tab: "replay",
    });
  });

  it("returns a view state without old keys unchanged", () => {
    const vs = { group: "x", direction: "TB", toString: 1, constructor: 2 };
    expect(renameLegacyViewKeys(vs)).toBe(vs);
    expect(renameLegacyViewKeys({})).toEqual({});
  });
});
