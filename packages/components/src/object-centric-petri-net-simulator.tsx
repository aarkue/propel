import {
  Editor,
  fireOcpnDetailed,
  isOcpnEnabled,
  ocpnElementsSvg,
  withGeometryOf,
  type OcpnFireGuard,
  type OcpnFiring,
  type TokenMarking,
  type ArcData,
  type PetriElements,
  type PetriNetNode,
  type PlaceData,
} from "@r4pm/components/petri";
import type { Edge } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Ocpn, OcpnInput } from "./viz";
import { normalizeOcpn } from "./petri/ocpn-input";
import { layoutOcpn, ocpnOverlays, useOtColor } from "./petri/ocpn-view";
import { colorForSeed, type FlowProps, useViewerConfig, type ViewerProps } from "./viewer/viewer-config";
import type { ControlsProps } from "./viewer/loadable";
import { useControls } from "./viewer/view-state";
import { useRegisterExport, type VectorExportSource } from "./viewer/export";
import {
  ObjectCentricSequence,
  type OcSequenceObject,
  type OcSequenceStep,
} from "./shared/ObjectCentricSequence";
import { Button } from "@r4pm/components/ui";

const ENABLED_RING = "0 0 0 2px #16a34a";

/** The objects a firing touched: consumed + produced token ids, deduped, tagged by the
 *  object type of their place. */
function firingObjects(typeOf: Map<string, string>, firing: OcpnFiring): OcSequenceObject[] {
  const typeById = new Map<string, string>();
  for (const rec of [firing.consume, firing.produce]) {
    for (const [place, ids] of Object.entries(rec)) {
      const ot = typeOf.get(place) ?? "";
      for (const id of ids) typeById.set(id, ot);
    }
  }
  return [...typeById].map(([id, objectType]) => ({ id, objectType }));
}

/** The state of the object-centric token game. Both fields are transient: controllable, but never
 *  kept in the view state. */
export interface ObjectCentricPetriNetSimulatorControls {
  /** Token (object) ids per place id; null for the initial marking. Default null. */
  marking: Record<string, string[]> | null;
  /** The steps fired so far; null for none. Default null. */
  trace: OcSequenceStep[] | null;
}

export const DEFAULT_OCPN_SIMULATOR_CONTROLS: ObjectCentricPetriNetSimulatorControls = {
  marking: null,
  trace: null,
};

const SIM_TRANSIENT: readonly (keyof ObjectCentricPetriNetSimulatorControls)[] = ["marking", "trace"];

/** `data` may omit the markings ({@link OcpnInput}); without an initial marking the net starts empty.
 *  A new `data` resets marking and trace. There is no forced firing: a firing consumes and produces
 *  concrete object ids, which a missing input token does not have. */
export interface ObjectCentricPetriNetSimulatorProps
  extends ViewerProps<Ocpn | OcpnInput>,
    ControlsProps<ObjectCentricPetriNetSimulatorControls> {
  /** Called after each firing with the transition id and the marking it left. */
  onFire?: (transitionId: string, marking: Record<string, string[]>) => void;
  /** Settings of the React Flow canvas, merged over the simulator's own (`nodesDraggable: false`,
   *  `zoomOnDoubleClick: false`; see {@link FlowProps}). */
  flowProps?: FlowProps;
  /** Decide which tokens fire together; defaults to consume-all on variable arcs. */
  fire?: OcpnFireGuard;
  /** Explicit, meaningful initial token ids per place (overrides generated ids). */
  initialTokens?: Record<string, string[]>;
  /** Render a single token; defaults to a colored dot with a short id + tooltip. */
  renderToken?: (id: string, objectType: string) => ReactNode;
  /** When provided, a "Save as OCEL" button appears; called with the current trace so a host
   *  can turn it into an object-centric event log. Kept out of the pure component. */
  onSaveAsLog?: (trace: OcSequenceStep[]) => void;
  /** Export-registry key; override to avoid a collision when multiple viewers share one export frame. */
  exportKey?: string;
}

function seedMarking(ocpn: Ocpn, explicit?: Record<string, string[]>): TokenMarking {
  if (explicit) return { ...explicit };
  const out: TokenMarking = {};
  for (const [place, count] of Object.entries(ocpn.initial_marking)) {
    out[place] = Array.from({ length: count }, (_, i) => `${place}#${i}`);
  }
  return out;
}

const NO_STEPS: OcSequenceStep[] = [];

const shortId = (id: string): string => {
  const i = id.lastIndexOf("#");
  return i >= 0 ? id.slice(i + 1) : id.slice(0, 3);
};

/**
 * Readonly object-centric Petri net where clicking an enabled transition fires it.
 * Tokens carry ids (object instances); variable arcs consume all tokens by default,
 * overridable via the `fire` guard.
 * Honors: colorOf, viz.
 */
export function ObjectCentricPetriNetSimulator(props: ObjectCentricPetriNetSimulatorProps) {
  const { data, fire, initialTokens, renderToken, onSaveAsLog, exportKey, onFire, flowProps } = props;
  const ocpn = useMemo(() => normalizeOcpn(data), [data]);
  const cfg = useViewerConfig(props);
  const { viz } = cfg;
  const otColor = useOtColor(cfg.colorOf);

  const initial = useMemo(() => seedMarking(ocpn, initialTokens), [ocpn, initialTokens]);
  const [controls, set] = useControls(DEFAULT_OCPN_SIMULATOR_CONTROLS, props, SIM_TRANSIENT);
  const marking: TokenMarking = controls.marking ?? initial;
  const trace = controls.trace ?? NO_STEPS;
  const [base, setBase] = useState<PetriElements>({ nodes: [], edges: [] });

  const reset = useCallback(() => set({ marking: null, trace: null }), [set]);
  // A new net starts over; the first one keeps a marking or trace the host passed.
  const shownInitial = useRef(initial);
  useEffect(() => {
    if (shownInitial.current === initial) return;
    shownInitial.current = initial;
    reset();
  }, [initial, reset]);

  useEffect(() => {
    let cancelled = false;
    layoutOcpn(viz, ocpn)
      .then(({ nodes, edges }) => {
        if (!cancelled) setBase({ nodes, edges });
      })
      .catch((e) => console.error("[ocpn] layout failed:", e));
    return () => {
      cancelled = true;
    };
  }, [ocpn, viz]);
  const keepLayout = useCallback(
    (nodes: PetriNetNode[], edges: Edge<ArcData>[]) => setBase((b) => withGeometryOf(b, { nodes, edges })),
    [],
  );

  const typeOf = useMemo(() => new Map(ocpn.places.map((p) => [p.name, p.object_type])), [ocpn]);
  const labelOf = useMemo(() => new Map(ocpn.transitions.map((t) => [t.name, t.label ?? null])), [ocpn]);

  const { placeOverlay, arcOverlay } = useMemo(() => {
    const overlays = ocpnOverlays(otColor, (id) => typeOf.get(id));
    return {
      arcOverlay: overlays.arcOverlay,
      placeOverlay: (id: string, d: PlaceData): Partial<PlaceData> => {
        const ot = d.objectType ?? "";
        const ids: string[] = marking[id] ?? [];
        return {
          ...overlays.placeOverlay(id, d),
          renderMarking: () => (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 2,
                justifyContent: "center",
                alignItems: "center",
                maxWidth: 44,
              }}
            >
              {ids.map((tokenId) =>
                renderToken ? (
                  <span key={tokenId}>{renderToken(tokenId, ot)}</span>
                ) : (
                  <span
                    key={tokenId}
                    title={tokenId}
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: "100%",
                      background: otColor(ot, "foreground"),
                      color: "#fff",
                      fontSize: 8,
                      fontFamily: "monospace",
                      fontWeight: 700,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {shortId(tokenId)}
                  </span>
                ),
              )}
            </div>
          ),
        };
      },
    };
  }, [marking, otColor, renderToken, typeOf]);

  // Transitions: enabled ones get a ring and fire on click, the others are dimmed.
  const display = useMemo<PetriElements>(
    () => ({
      edges: base.edges,
      nodes: base.nodes.map((n): PetriNetNode => {
        if (n.type !== "transition") return n;
        if (!isOcpnEnabled(ocpn, marking, n.id, fire))
          return { ...n, data: { ...n.data, elementStyle: { opacity: 0.4 } } };
        return {
          ...n,
          data: {
            ...n.data,
            style: { cursor: "pointer", boxShadow: ENABLED_RING },
            onClick: () => {
              const res = fireOcpnDetailed(ocpn, marking, n.id, { guard: fire });
              if (!res) return;
              set((prev) => ({
                marking: res.marking,
                trace: [
                  ...(prev.trace ?? NO_STEPS),
                  {
                    transitionId: n.id,
                    label: labelOf.get(n.id) ?? null,
                    objects: firingObjects(typeOf, res.firing),
                  },
                ],
              }));
              onFire?.(n.id, res.marking);
            },
          },
        };
      }),
    }),
    [base, ocpn, marking, fire, labelOf, typeOf, set, onFire],
  );

  const displayRef = useRef(display);
  displayRef.current = display;
  const ocpnRef = useRef(ocpn);
  ocpnRef.current = ocpn;
  const markingRef = useRef(marking);
  markingRef.current = marking;
  const colorOfRef = useRef(cfg.colorOf);
  colorOfRef.current = cfg.colorOf;
  const exportSource = useMemo<VectorExportSource | null>(
    () =>
      viz
        ? {
            label: "Object-centric Petri net (current marking)",
            // The current marking is drawn as the initial one.
            toSvg: () => {
              const current = Object.fromEntries(
                Object.entries(markingRef.current)
                  .filter(([, ids]) => ids.length > 0)
                  .map(([place, ids]) => [place, ids.length]),
              );
              return ocpnElementsSvg(
                viz,
                { ...ocpnRef.current, initial_marking: current },
                displayRef.current,
                (ot) => colorOfRef.current?.("objectType", ot),
              );
            },
          }
        : null,
    [viz],
  );
  useRegisterExport(exportKey ?? "ocpn-simulator", exportSource);

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", minHeight: 256 }}>
      <div style={{ position: "absolute", inset: 0 }}>
        <Editor
          readOnly
          viz={viz}
          ocpn={ocpn}
          onLayoutChange={keepLayout}
          showExportControls={false}
          nodes={display.nodes}
          edges={display.edges}
          placeOverlay={placeOverlay}
          arcOverlay={arcOverlay}
          flowProps={{ nodesDraggable: false, zoomOnDoubleClick: false, ...flowProps }}
        />
      </div>
      <div
        className="bg-(--color-panel-translucent) backdrop-blur-sm"
        style={{
          position: "absolute",
          left: 8,
          right: 48,
          bottom: 8,
          zIndex: 6,
          display: "flex",
          flexDirection: "column",
          gap: 6,
          padding: "5px 6px",
          borderRadius: 8,
          border: "1px solid var(--gray-a5)",
        }}
      >
        <div
          style={{ maxHeight: 150, overflowY: "auto", display: "flex", alignItems: "center", minHeight: 24 }}
        >
          {trace.length === 0 ? (
            <span style={{ fontSize: 11, color: "var(--gray-9)" }}>
              Click an enabled transition to build a trace
            </span>
          ) : (
            <ObjectCentricSequence
              steps={trace}
              colorOf={(ot) => otColor(ot)}
              activityColorOf={(a) => cfg.colorOf?.("activity", a) ?? colorForSeed(a)}
            />
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Button variant="soft" size="1" onClick={reset}>
            Reset
          </Button>
          {onSaveAsLog && (
            <Button
              variant="soft"
              size="1"
              disabled={trace.length === 0}
              title="Create an object-centric event log from this trace"
              onClick={() => onSaveAsLog(trace)}
            >
              Save as OCEL
            </Button>
          )}
          <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--gray-9)", flexShrink: 0 }}>
            {trace.length} step{trace.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>
    </div>
  );
}
