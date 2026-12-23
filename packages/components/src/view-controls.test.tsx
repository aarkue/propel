import { Theme } from "@r4pm/components/ui";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActivityChart } from "./charts/activity-chart";
import { DFGViewer } from "./dfg";
import type { Dfg } from "./viz/types";

// Plotly needs a browser global at import.
vi.mock("react-plotly.js", () => ({ default: () => null }));

const noop = () => {};
const render = (el: ReactElement) => renderToStaticMarkup(<Theme>{el}</Theme>);
const counts = { a: 10, b: 5 };
const dfg: Dfg = {
  activities: { a: 2, b: 2 },
  directly_follows_relations: [[["a", "b"], 2]],
  start_activities: { a: 2 },
  end_activities: { b: 2 },
};

describe("view controls", () => {
  it("shows a chart control pinned without onControlsChange read-only, the others as menus", () => {
    const html = render(<ActivityChart counts={counts} controls={{ chartType: "pie" }} />);
    expect(html).toContain("r4pm-readonly-value");
    expect(html).toContain("Donut");
    expect(html.match(/r4pm-option-trigger/g)).toHaveLength(1);
  });

  it("keeps the chart menus with onControlsChange", () => {
    const html = render(
      <ActivityChart counts={counts} controls={{ chartType: "pie" }} onControlsChange={noop} />,
    );
    expect(html).not.toContain("r4pm-readonly-value");
    expect(html.match(/r4pm-option-trigger/g)).toHaveLength(2);
  });

  it("disables a pinned DFG setting without onControlsChange, keeps it with one", () => {
    const direction = (html: string) => html.match(/aria-label="Layout direction".*?<\/div>/)?.[0] ?? "";
    const pinned = render(<DFGViewer data={dfg} controls={{ direction: "LR" }} />);
    expect(direction(pinned)).toContain("disabled");
    expect(pinned).toContain('aria-label="More arcs"');
    expect(pinned).not.toMatch(/aria-label="More arcs"[^>]*disabled/);
    const handled = render(<DFGViewer data={dfg} controls={{ direction: "LR" }} onControlsChange={noop} />);
    expect(direction(handled)).not.toBe("");
    expect(direction(handled)).not.toContain("disabled");
  });
});
