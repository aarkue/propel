import { Theme } from "@r4pm/components/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ObjectCentricPetriNetWorkbench } from "./object-centric-petri-net-workbench";
import type { PetriNet } from "./petri-net";
import { PetriNetWorkbench, type PetriNetWorkbenchProps } from "./petri-net-workbench";
import { ProcessTreeWorkbench } from "./process-tree-workbench";
import type { Ocpn } from "./viz";
import type { ProcessTree } from "./viz/types";

const net: PetriNet = { places: [], transitions: [], arcs: [], initial_marking: {} };
const noop = () => {};
const render = (p: Partial<PetriNetWorkbenchProps>) =>
  renderToStaticMarkup(
    <Theme>
      <PetriNetWorkbench data={net} {...p} />
    </Theme>,
  );

describe("workbench controls", () => {
  it("shows a controlled field without onControlsChange read-only", () => {
    const html = render({ controls: { mode: "simulate", forcedFiring: true } });
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain('role="radiogroup"');
    expect(html).toContain("r4pm-readonly-value");
    expect(html).toContain("Force fire");
  });

  it("keeps the widgets with onControlsChange", () => {
    const html = render({ controls: { mode: "simulate", forcedFiring: true }, onControlsChange: noop });
    expect(html).toContain('role="switch"');
    expect(html).not.toContain("r4pm-readonly-value");
  });

  it("keeps the widgets for uncontrolled fields", () => {
    const html = render({});
    expect(html).not.toContain("r4pm-readonly-value");
  });

  it("shows a fixed mode read-only in the OCPN and process tree workbenches", () => {
    const ocpn = { places: [], transitions: [], arcs: [] } as unknown as Ocpn;
    const tree: ProcessTree = { root: { Leaf: { activity_label: { Activity: "a" } } } };
    for (const el of [
      <ObjectCentricPetriNetWorkbench key="o" data={ocpn} controls={{ mode: "edit" }} />,
      <ProcessTreeWorkbench key="t" data={tree} controls={{ mode: "edit" }} />,
    ]) {
      const html = renderToStaticMarkup(<Theme>{el}</Theme>);
      expect(html).toContain("r4pm-readonly-value");
      expect(html).toContain("Edit");
    }
  });
});
