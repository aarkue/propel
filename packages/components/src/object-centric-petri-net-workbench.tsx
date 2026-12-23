import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { SegmentedControl } from "@r4pm/components/ui";
import { ObjectCentricPetriNetViewer, type OcpnBadge } from "./object-centric-petri-net";
import {
  DEFAULT_OCPN_SIMULATOR_CONTROLS,
  ObjectCentricPetriNetSimulator,
  type ObjectCentricPetriNetSimulatorControls,
} from "./object-centric-petri-net-simulator";
import { shownMode, useWorkbench, type WorkbenchMode } from "./shared/use-workbench";
import type { ControlsProps, JoinControls } from "./viewer/loadable";
import { isFixedControl, useControls } from "./viewer/view-state";
import { ReadOnlyValue } from "./kit";
import type { OcSequenceStep } from "./shared/ObjectCentricSequence";
import type { FlowProps, ViewerProps } from "./viewer/viewer-config";
import type { Ocpn, OcpnInput } from "./viz";
import { normalizeOcpn } from "./petri/ocpn-input";

export type OcpnMode = WorkbenchMode;

/** The workbench's own state. */
export interface ObjectCentricPetriNetWorkbenchOwnControls {
  /** Default "view". */
  mode: OcpnMode;
}

/** The state of the OCPN workbench: its own fields plus the replay view's
 *  {@link ObjectCentricPetriNetSimulatorControls}. Also its view-state keys (`marking` and `trace`
 *  are transient). */
export type ObjectCentricPetriNetWorkbenchControls = JoinControls<
  ObjectCentricPetriNetWorkbenchOwnControls,
  ObjectCentricPetriNetSimulatorControls
>;

export const DEFAULT_OCPN_WORKBENCH_CONTROLS: ObjectCentricPetriNetWorkbenchControls = {
  mode: "view",
  ...DEFAULT_OCPN_SIMULATOR_CONTROLS,
};

const TRANSIENT: readonly (keyof ObjectCentricPetriNetWorkbenchControls)[] = ["marking", "trace"];
const ALL_MODES: OcpnMode[] = ["view", "simulate", "edit"];
const MODE_LABEL: Record<OcpnMode, string> = { view: "View", simulate: "Replay", edit: "Edit" };

/** `data` may omit the markings ({@link OcpnInput}); edits are reported as a complete {@link Ocpn}.
 *  The viewer config (`colorOf`, `viz`, `onSelect`, ...), `flowProps` and `exportKey` reach the
 *  inner views. The replay view has no forced firing (see `ObjectCentricPetriNetSimulator`).
 *  View-state key: `mode`. One `ViewStateProvider` serves one view. */
export interface ObjectCentricPetriNetWorkbenchProps
  extends ViewerProps<Ocpn | OcpnInput>,
    ControlsProps<ObjectCentricPetriNetWorkbenchControls> {
  /** The modes offered, in order; the mode switch is hidden with one. Default all three. */
  modes?: OcpnMode[];
  /** Fired whenever the current (possibly edited) net changes. */
  onNetChange?: (net: Ocpn) => void;
  /** Host-supplied buttons (e.g. a backend export); receive the current net. */
  toolbar?: (net: Ocpn) => ReactNode;
  /** Host handler to turn a simulation trace into an OCEL. When set, the simulator shows a
   *  "Save as OCEL" button. */
  onSaveTraceAsLog?: (trace: OcSequenceStep[]) => void;
  /** Object types drawn in the transitions of the view, by activity. */
  badges?: Record<string, OcpnBadge[]>;
  /** Settings of the React Flow canvas of the inner views (see {@link FlowProps}). */
  flowProps?: FlowProps;
  /** Export-registry key of the inner views. */
  exportKey?: string;
}

/** View / Replay / Edit toggle over one object-centric Petri net. Pure.
 *  Honors: colorOf, onSelect (transition, place), actions, onElementContextMenu, viz. */
export function ObjectCentricPetriNetWorkbench({
  data,
  modes = ALL_MODES,
  onNetChange,
  toolbar,
  onSaveTraceAsLog,
  badges,
  flowProps,
  exportKey,
  controls: controlled,
  onControlsChange,
  defaultControls,
  ...config
}: ObjectCentricPetriNetWorkbenchProps) {
  const net = useMemo(() => normalizeOcpn(data), [data]);
  const [controls, set] = useControls(
    DEFAULT_OCPN_WORKBENCH_CONTROLS,
    { controls: controlled, onControlsChange, defaultControls },
    TRANSIENT,
  );
  const mode = shownMode(controls.mode, modes);
  const { currentNet, editSeed, handleEdit } = useWorkbench(net, mode, onNetChange);
  const inner = { ...config, flowProps, exportKey };
  // An edited or new net starts the replay over, as a fresh simulator would.
  const replayed = useRef(currentNet);
  useEffect(() => {
    if (replayed.current === currentNet) return;
    replayed.current = currentNet;
    set({ marking: null, trace: null });
  }, [currentNet, set]);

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
            <SegmentedControl.Root size="1" value={mode} onValueChange={(v) => set({ mode: v as OcpnMode })}>
              {modes.map((m) => (
                <SegmentedControl.Item key={m} value={m}>
                  {MODE_LABEL[m]}
                </SegmentedControl.Item>
              ))}
            </SegmentedControl.Root>
          ))}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>{toolbar?.(currentNet)}</div>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {mode === "view" && <ObjectCentricPetriNetViewer {...inner} data={currentNet} badges={badges} />}
        {mode === "simulate" && (
          <ObjectCentricPetriNetSimulator
            {...inner}
            data={currentNet}
            onSaveAsLog={onSaveTraceAsLog}
            controls={{ marking: controls.marking, trace: controls.trace }}
            onControlsChange={({ marking, trace }) => set({ marking, trace })}
          />
        )}
        {mode === "edit" && (
          <ObjectCentricPetriNetViewer {...inner} data={editSeed} editable onChange={handleEdit} />
        )}
      </div>
    </div>
  );
}
