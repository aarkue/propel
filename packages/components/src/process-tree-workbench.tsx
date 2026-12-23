import { SegmentedControl } from "@r4pm/components/ui";
import type { ReactNode } from "react";
import { ProcessTreeViewer } from "./process-tree";
import { shownMode, useWorkbench, type WorkbenchMode } from "./shared/use-workbench";
import type { ControlsProps } from "./viewer/loadable";
import { isFixedControl, useControls } from "./viewer/view-state";
import { ReadOnlyValue } from "./kit";
import type { FlowProps, ViewerProps } from "./viewer/viewer-config";
import type { ProcessTree } from "./viz/types";

export type ProcessTreeMode = Extract<WorkbenchMode, "view" | "edit">;

/** The state of {@link ProcessTreeWorkbench}, also its view-state keys. */
export interface ProcessTreeWorkbenchControls {
  /** Default "view". */
  mode: ProcessTreeMode;
}

export const DEFAULT_PROCESS_TREE_WORKBENCH_CONTROLS: ProcessTreeWorkbenchControls = { mode: "view" };

const ALL_MODES: ProcessTreeMode[] = ["view", "edit"];
const MODE_LABEL: Record<ProcessTreeMode, string> = { view: "View", edit: "Edit" };

/** The viewer config (`viz`, `onSelect`, ...), `flowProps` and `exportKey` reach the
 *  inner views. View-state key: `mode`. One `ViewStateProvider` serves one view. */
export interface ProcessTreeWorkbenchProps
  extends ViewerProps<ProcessTree>,
    ControlsProps<ProcessTreeWorkbenchControls> {
  /** The modes offered, in order; the mode switch is hidden with one. Default both. */
  modes?: ProcessTreeMode[];
  /** Fired whenever the current (possibly edited) tree changes. */
  onTreeChange?: (tree: ProcessTree) => void;
  /** Host-supplied buttons; receive the current tree. */
  toolbar?: (tree: ProcessTree) => ReactNode;
  /** Settings of the React Flow canvas of the inner views (see {@link FlowProps}). */
  flowProps?: FlowProps;
  /** Export-registry key of the inner views. */
  exportKey?: string;
}

/** View / Edit toggle over one process tree. Pure.
 *  Honors: onSelect (activity), actions, onElementContextMenu, viz. */
export function ProcessTreeWorkbench({
  data,
  modes = ALL_MODES,
  onTreeChange,
  toolbar,
  flowProps,
  exportKey,
  controls: controlled,
  onControlsChange,
  defaultControls,
  ...config
}: ProcessTreeWorkbenchProps) {
  const [controls, set] = useControls(DEFAULT_PROCESS_TREE_WORKBENCH_CONTROLS, {
    controls: controlled,
    onControlsChange,
    defaultControls,
  });
  const mode = shownMode(controls.mode, modes);
  const { currentNet: currentTree, editSeed, handleEdit } = useWorkbench(data, mode, onTreeChange);
  const inner = { ...config, flowProps, exportKey };

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* paddingRight reserves the top-right corner for the frame's floating export button. */}
      <div
        data-export-ignore
        style={{
          display: "flex",
          gap: 8,
          padding: 4,
          paddingRight: 48,
          alignItems: "center",
          borderBottom: "1px solid var(--gray-5)",
        }}
      >
        {modes.length > 1 &&
          (isFixedControl(controlled, onControlsChange, "mode") ? (
            <ReadOnlyValue label="Mode" value={MODE_LABEL[mode]} />
          ) : (
            <SegmentedControl.Root
              size="1"
              value={mode}
              onValueChange={(v) => set({ mode: v as ProcessTreeMode })}
            >
              {modes.map((m) => (
                <SegmentedControl.Item key={m} value={m}>
                  {MODE_LABEL[m]}
                </SegmentedControl.Item>
              ))}
            </SegmentedControl.Root>
          ))}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>{toolbar?.(currentTree)}</div>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {mode === "view" && <ProcessTreeViewer {...inner} data={currentTree} />}
        {mode === "edit" && <ProcessTreeViewer {...inner} data={editSeed} editable onChange={handleEdit} />}
      </div>
    </div>
  );
}
