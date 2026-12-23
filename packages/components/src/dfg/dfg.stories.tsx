import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
// Minimal example: what an external consumer imports.
import { DEFAULT_DFG_CONTROLS, type DfgControls, DFGViewer, type Dfg, type DfgInput } from "@r4pm/components";
import type { DfPerformance } from "./util/performance-types";
import "@r4pm/components/styles.css";

const sample: Dfg = {
  activities: { "register request": 6, examine: 4, decide: 6, pay: 5 },
  directly_follows_relations: [
    [["register request", "examine"], 4],
    [["register request", "decide"], 2],
    [["examine", "decide"], 4],
    [["decide", "pay"], 5],
    [["pay", "pay"], 1],
  ],
  start_activities: { "register request": 6 },
  end_activities: { pay: 5 },
};

const performance: DfPerformance = {
  arcs: [
    {
      source: "register request",
      target: "examine",
      count: 4,
      min_ms: 6e4,
      max_ms: 3.6e5,
      mean_ms: 1.8e5,
      median_ms: 1.6e5,
      p90_ms: 3.2e5,
    },
    {
      source: "examine",
      target: "decide",
      count: 4,
      min_ms: 8.64e7,
      max_ms: 2.592e8,
      mean_ms: 1.728e8,
      median_ms: 1.7e8,
      p90_ms: 2.4e8,
    },
    {
      source: "decide",
      target: "pay",
      count: 5,
      min_ms: 4.32e7,
      max_ms: 1.728e8,
      mean_ms: 8.64e7,
      median_ms: 8.6e7,
      p90_ms: 1.5e8,
    },
  ],
};

const meta = {
  title: "Viewers/Directly-Follows Graph",
  component: DFGViewer,
  parameters: { frame: { mode: "canvas", height: 540 }, docs: { story: { iframeHeight: 580 } } },
} satisfies Meta<typeof DFGViewer>;
export default meta;

export const DFG: StoryObj = {
  name: "Frequency",
  render: () => <DFGViewer data={sample} />,
};

export const DFGPerformance: StoryObj = {
  name: "With performance",
  render: () => <DFGViewer data={sample} performance={performance} />,
};

const namesOnly: DfgInput = {
  activities: ["register request", "examine", "decide", "pay", "archive"],
  directly_follows_relations: [
    ["register request", "examine"],
    ["register request", "decide"],
    ["examine", "decide"],
    ["decide", "pay"],
  ],
  start_activities: ["register request"],
  end_activities: ["pay"],
};

/** Activity names and arcs without counts: every arc is drawn, unlabeled, and an activity without
 *  arcs (`archive`) stands alone. */
export const DFGNamesOnly: StoryObj = {
  name: "Names only",
  render: () => <DFGViewer data={namesOnly} />,
};

// At 7 arcs, the most frequent ones leave `reject` without a way out and `notify` without a way in.
const deadEnds: Dfg = {
  activities: { register: 100, check: 100, approve: 60, reject: 45, notify: 45, escalate: 12, archive: 100 },
  directly_follows_relations: [
    [["register", "check"], 100],
    [["check", "approve"], 48],
    [["check", "reject"], 45],
    [["check", "escalate"], 12],
    [["escalate", "approve"], 12],
    [["reject", "notify"], 45],
    [["notify", "archive"], 45],
    [["approve", "archive"], 55],
    [["approve", "check"], 5],
  ],
  start_activities: { register: 100 },
  end_activities: { archive: 100 },
};

function ArcFilters() {
  const [controls, setControls] = useState<DfgControls>({ ...DEFAULT_DFG_CONTROLS, edgeSlider: 7 });
  return (
    <div style={{ display: "flex", gap: 8, height: "100%" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <DFGViewer
          data={deadEnds}
          arcFilter="top"
          controls={controls}
          onControlsChange={setControls}
          exportKey="dfg-top"
        />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <DFGViewer
          data={deadEnds}
          arcFilter="connected"
          controls={controls}
          onControlsChange={setControls}
          exportKey="dfg-connected"
        />
      </div>
    </div>
  );
}

/** The same slider value under `arcFilter="top"` (left) and `"connected"` (the default, right);
 *  both share one state, so either slider moves both. At 7, "connected" adds `reject -> notify`,
 *  which gives `reject` a way out and `notify` a way in. */
export const DFGArcFilter: StoryObj = {
  name: "Arc filter: top vs. connected",
  render: () => <ArcFilters />,
};

/** `settings={false}`: no settings card; the host fixes direction and arcs through `controls`. */
export const DFGNoSettings: StoryObj = {
  name: "Without settings card",
  render: () => <DFGViewer data={deadEnds} settings={false} arcFilter="all" controls={{ direction: "LR" }} />,
};

function Controlled() {
  const [controls, setControls] = useState<DfgControls>(DEFAULT_DFG_CONTROLS);
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ display: "flex", gap: 8, padding: 8, fontSize: 12, alignItems: "center" }}>
        <button
          type="button"
          onClick={() => setControls((c) => ({ ...c, direction: c.direction === "TB" ? "LR" : "TB" }))}
        >
          Toggle direction
        </button>
        <button type="button" onClick={() => setControls(DEFAULT_DFG_CONTROLS)}>
          Reset
        </button>
        <code>{JSON.stringify(controls)}</code>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <DFGViewer data={deadEnds} controls={controls} onControlsChange={setControls} />
      </div>
    </div>
  );
}

/** Host-held state: `controls` + `onControlsChange`. The settings card and the host's buttons edit
 *  the same object. */
export const DFGControlled: StoryObj = {
  name: "Controlled",
  render: () => <Controlled />,
};
