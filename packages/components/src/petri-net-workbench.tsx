import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { SegmentedControl, Switch, Text } from "@r4pm/components/ui";
import { normalizePetriNet, PetriNetViewer, type PetriNet, type RustPetriNet } from "./petri-net";
import {
  DEFAULT_PETRI_NET_SIMULATOR_CONTROLS,
  PetriNetSimulator,
  type PetriNetSimulatorControls,
  type SimTrace,
} from "./petri-net-simulator";
import { shownMode, useWorkbench, type WorkbenchMode } from "./shared/use-workbench";
import type { ControlsProps, JoinControls } from "./viewer/loadable";
import { isFixedControl, useControls } from "./viewer/view-state";
import { ReadOnlyValue } from "./kit";
import type { FlowProps, ViewerProps } from "./viewer/viewer-config";

export type PetriNetMode = WorkbenchMode;

/** The workbench's own state: the mode and the replay view's "Force fire" toggle. */
export interface PetriNetWorkbenchOwnControls {
  /** Default "view". */
  mode: PetriNetMode;
  /** Force-fire not-enabled transitions in the replay view (token-replay style; see
   *  `PetriNetSimulator.allowForcedFiring`). Default false. */
  forcedFiring: boolean;
}

/** The state of the Petri net workbench: its own fields plus the replay view's
 *  {@link PetriNetSimulatorControls}. Also its view-state keys (`marking` and `traces` are
 *  transient). */
export type PetriNetWorkbenchControls = JoinControls<PetriNetWorkbenchOwnControls, PetriNetSimulatorControls>;

export const DEFAULT_PETRI_NET_WORKBENCH_CONTROLS: PetriNetWorkbenchControls = {
  mode: "view",
  forcedFiring: false,
  ...DEFAULT_PETRI_NET_SIMULATOR_CONTROLS,
};

const TRANSIENT: readonly (keyof PetriNetWorkbenchControls)[] = ["marking", "traces"];
const ALL_MODES: PetriNetMode[] = ["view", "simulate", "edit"];

/** `data` is a {@link PetriNet} or a {@link RustPetriNet}; edits are reported as a {@link PetriNet}.
 *  The viewer config (`colorOf`, `viz`, `onSelect`, ...), `flowProps` and `exportKey` reach the
 *  inner views. View-state keys: `mode`, `forcedFiring`. One `ViewStateProvider` serves one view. */
export interface PetriNetWorkbenchProps
  extends ViewerProps<PetriNet | RustPetriNet>,
    ControlsProps<PetriNetWorkbenchControls> {
  /** The modes offered, in order; the mode switch is hidden with one. Default all three. */
  modes?: PetriNetMode[];
  /** Fired whenever the current (possibly edited) net changes. */
  onNetChange?: (net: PetriNet) => void;
  /** Host-supplied buttons (e.g. backend PNML export); receive the current net. */
  toolbar?: (net: PetriNet) => ReactNode;
  /** Host handler to turn the recorded replay traces into an event-log dataset. When
   *  set, the replay view shows a "Save as log" button. */
  onSaveTraceAsLog?: (traces: SimTrace[]) => void;
  /** Settings of the React Flow canvas of the inner views (see {@link FlowProps}). */
  flowProps?: FlowProps;
  /** Export-registry key of the inner views. */
  exportKey?: string;
}

/** View / Replay / Edit toggle over one Petri net. Pure.
 *  Honors: colorOf, onSelect (transition, place), actions, onElementContextMenu, viz. */
export function PetriNetWorkbench({
  data,
  modes = ALL_MODES,
  onNetChange,
  toolbar,
  onSaveTraceAsLog,
  flowProps,
  exportKey,
  controls: controlled,
  onControlsChange,
  defaultControls,
  ...config
}: PetriNetWorkbenchProps) {
  const net = useMemo(() => normalizePetriNet(data), [data]);
  const [controls, set] = useControls(
    DEFAULT_PETRI_NET_WORKBENCH_CONTROLS,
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
    set({ marking: null, traces: null });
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
            <SegmentedControl.Root
              size="1"
              value={mode}
              onValueChange={(v) => set({ mode: v as PetriNetMode })}
            >
              {modes.map((m) => (
                <SegmentedControl.Item key={m} value={m}>
                  {MODE_LABEL[m]}
                </SegmentedControl.Item>
              ))}
            </SegmentedControl.Root>
          ))}
        {mode === "simulate" && isFixedControl(controlled, onControlsChange, "forcedFiring") && (
          <ReadOnlyValue label="Force fire" value={controls.forcedFiring ? "on" : "off"} />
        )}
        {mode === "simulate" && !isFixedControl(controlled, onControlsChange, "forcedFiring") && (
          <Text
            as="label"
            size="1"
            color="gray"
            title="Allow firing not-enabled transitions; missing tokens are counted (token replay)"
            style={{ display: "flex", alignItems: "center", gap: 6 }}
          >
            <Switch
              size="1"
              checked={controls.forcedFiring}
              onCheckedChange={(forcedFiring) => set({ forcedFiring })}
            />
            Force fire
          </Text>
        )}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>{toolbar?.(currentNet)}</div>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {mode === "view" && <PetriNetViewer {...inner} data={currentNet} />}
        {mode === "simulate" && (
          <PetriNetSimulator
            {...inner}
            data={currentNet}
            onSaveAsLog={onSaveTraceAsLog}
            allowForcedFiring={controls.forcedFiring}
            controls={{ marking: controls.marking, traces: controls.traces }}
            onControlsChange={({ marking, traces }) => set({ marking, traces })}
          />
        )}
        {mode === "edit" && <PetriNetViewer {...inner} data={editSeed} editable onChange={handleEdit} />}
      </div>
    </div>
  );
}

const MODE_LABEL: Record<PetriNetMode, string> = { view: "View", simulate: "Replay", edit: "Edit" };
