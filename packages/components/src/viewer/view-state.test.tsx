import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { useControls, useViewSetting, ViewStateProvider } from "./view-state";

describe("useViewSetting", () => {
  it("keeps both writes when two settings change before the host re-renders", () => {
    const writes: Record<string, unknown>[] = [];
    let setVariant: (v: number) => void = () => {};
    let setCase: (v: string | null) => void = () => {};
    function Probe() {
      setVariant = useViewSetting("variant", 0)[1];
      setCase = useViewSetting<string | null>("case", null)[1];
      return null;
    }
    renderToStaticMarkup(
      <ViewStateProvider viewState={{ case: "c1", bands: true }} onViewStateChange={(s) => writes.push(s)}>
        <Probe />
      </ViewStateProvider>,
    );
    setVariant(3);
    setCase(null);
    expect(writes[writes.length - 1]).toEqual({ variant: 3, case: null, bands: true });
  });
});

interface Probe {
  direction: "TB" | "LR";
  slider: number | null;
  types: string[];
}
const DEFAULTS: Probe = { direction: "TB", slider: null, types: [] };

describe("useControls", () => {
  function run(
    viewState: Partial<Probe> | undefined,
    controls: Partial<Probe> | undefined,
    transient?: readonly (keyof Probe)[],
    defaultControls?: Partial<Probe>,
  ) {
    const writes: Partial<Probe>[] = [];
    const changes: Probe[] = [];
    let state: Probe = DEFAULTS;
    let update: (patch: Partial<Probe>) => void = () => {};
    function View() {
      [state, update] = useControls(
        DEFAULTS,
        { controls, onControlsChange: (next) => changes.push(next), defaultControls },
        transient,
      );
      return null;
    }
    renderToStaticMarkup(
      viewState === undefined ? (
        <View />
      ) : (
        <ViewStateProvider<Probe> viewState={viewState} onViewStateChange={(s) => writes.push(s)}>
          <View />
        </ViewStateProvider>
      ),
    );
    return { state: () => state, update: (p: Partial<Probe>) => update(p), writes, changes };
  }

  it("merges controlled fields over the view state over the defaults", () => {
    const r = run({ direction: "LR", types: ["a"] }, { slider: null, types: ["b"] });
    expect(r.state()).toEqual({ direction: "LR", slider: null, types: ["b"] });
  });

  it("starts from defaultControls where the view state holds no value", () => {
    const r = run({ direction: "LR" }, undefined, undefined, { direction: "TB", slider: 4 });
    expect(r.state()).toEqual({ direction: "LR", slider: 4, types: [] });
    expect(run(undefined, { slider: 1 }, undefined, { slider: 4 }).state().slider).toBe(1);
  });

  it("writes only uncontrolled fields to the view state and reports the full state", () => {
    const r = run({}, { slider: 3 });
    r.update({ direction: "LR" });
    r.update({ slider: 5 });
    expect(r.writes[r.writes.length - 1]).toEqual({ direction: "LR" });
    expect(r.changes).toEqual([
      { direction: "LR", slider: 3, types: [] },
      { direction: "LR", slider: 5, types: [] },
    ]);
  });

  it("writes only the fields that changed", () => {
    const r = run({ types: ["a"] }, undefined);
    r.update({ ...r.state(), direction: "LR" });
    r.update({ direction: "LR" });
    expect(r.writes).toEqual([{ types: ["a"], direction: "LR" }]);
    expect(r.changes).toHaveLength(1);
  });

  it("works without a provider", () => {
    const r = run(undefined, undefined);
    r.update({ types: ["x"] });
    expect(r.changes).toEqual([{ direction: "TB", slider: null, types: ["x"] }]);
  });

  it("keeps transient fields out of the view state", () => {
    const r = run({ slider: 7 }, undefined, ["slider"]);
    expect(r.state().slider).toBeNull();
    r.update({ slider: 4, direction: "LR" });
    expect(r.writes).toEqual([{ slider: 7, direction: "LR" }]);
    expect(r.changes).toEqual([{ direction: "LR", slider: 4, types: [] }]);
  });
});
