import { AlignmentNetViewer } from "@r4pm/components";
import { PiGraph } from "react-icons/pi";
import {
  AlignmentModelBar,
  alignmentResolve,
  useMissingModel,
  toFrontendAlignments,
  type ModelSource,
} from "./_alignment";
import { defineResolvedVis } from "./define-vis";

export const vis = defineResolvedVis({
  type: "alignmentNet",
  name: "Alignments (net)",
  description: "Alignment path overlaid on the chosen model net.",
  category: "conformance",
  icon: PiGraph,
  supports: ["EventLog"],
  keywords: ["alignment", "net", "path", "conformance"],
  order: 6,
  deferred: true,
  controls: { initial: null as ModelSource | null, useMissing: useMissingModel },
  source: { needs: "EventLog", resolve: alignmentResolve },
  viewer: { LogAlignments: toFrontendAlignments },
  panelControlsBar: (controls, set, datasetId) => (
    <AlignmentModelBar value={controls} onChange={set} datasetId={datasetId} />
  ),
  // The vis controls are the model source, not the viewer's own controls.
  component: ({ controls: _model, onControlsChange: _set, ...props }) => <AlignmentNetViewer {...props} />,
});
