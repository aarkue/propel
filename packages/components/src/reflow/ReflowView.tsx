import { Button, Flex, Switch, Text } from "@r4pm/components/ui";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { inkOn } from "../dfg/util/colors";
import {
  fmtInt,
  Metric,
  MetricRow,
  type Option,
  OptionMenu,
  Section,
  Toolbar,
  ToolbarDivider,
  TypeChip,
} from "../kit";
import { type EngineViewProps, LoadGate, useLoad } from "../viewer/loadable";
import { isFixedControl, useControls } from "../viewer/view-state";
import { useViewerConfig, type ViewerConfig } from "../viewer/viewer-config";
import { type ReflowCellState, gridOrder, type ReflowCell, type ReflowSummary, viaText } from "./model";

export interface ReflowControls {
  /** Share of events a relation must hold for. Engine parameter. Default 0.95. */
  theta: number;
  /** Engine parameter. Default "heuristic". */
  search: "heuristic" | "exact";
  /** Also write participations a relation determines. Engine parameter. Default false. */
  expand: boolean;
  /** An edited flow layer as (activity, object type) pairs; null for the search result. Engine
   *  parameter. Default null. */
  flow: [string, string][] | null;
  /** The inspected cell as (activity, object type). Display setting. Default null. */
  selected: [string, string] | null;
}

export const DEFAULT_REFLOW_CONTROLS: ReflowControls = {
  theta: 0.95,
  search: "heuristic",
  expand: false,
  flow: null,
  selected: null,
};

const ENGINE: readonly (keyof ReflowControls)[] = ["theta", "search", "expand", "flow"];

const cellKey = (activity: string, objectType: string) => `${activity}\n${objectType}`;

interface ReflowOptions {
  /** Toolbar actions at the end, e.g., making the flow log. */
  toolbarEnd?: ReactNode;
  /** The flowing cells of the search result, as (activity, object type) pairs like
   *  `controls.flow`. With `onControlsChange` or `load`, and `flow` not pinned in `controls`
   *  without `onControlsChange`, cells can be moved in and out of the flow layer, and the cells that
   *  differ from these are marked. */
  searchFlow?: [string, string][];
}

/** Props of {@link ReflowView}. `theta`, `search`, `expand` and `flow` are engine parameters:
 *  interactive with `onControlsChange` or `load` unless pinned in `controls` without
 *  `onControlsChange`, else plain text. Selecting a cell calls
 *  `onSelect` with scope `"reflowCell"`, key `activity + "\n" + objectType` and data
 *  `{ activity, objectType }`. View-state keys: the fields of {@link ReflowControls}. One
 *  `ViewStateProvider` serves one view. */
export type ReflowViewProps = EngineViewProps<ReflowSummary, ReflowControls> & ReflowOptions;

const THETAS: Option<string>[] = [
  { value: "1", label: "100%", description: "A type follows only if it does for every event" },
  { value: "0.99", label: "99%", description: "Tolerate 1% of events that break the relation" },
  { value: "0.95", label: "95%", description: "Tolerate 5% (default)" },
  { value: "0.9", label: "90%", description: "Tolerate 10%, for fewer arcs and a rougher reconstruction" },
];
const SEARCHES: Option<ReflowControls["search"]>[] = [
  { value: "heuristic", label: "Heuristic", description: "Fast, and usually finds the fewest arcs" },
  {
    value: "exact",
    label: "Exact",
    description: "Branch and bound for the fewest arcs, within a work budget",
  },
];
const EXPAND: Option<"off" | "on">[] = [
  { value: "off", label: "Off", description: "Only participations the log records" },
  {
    value: "on",
    label: "On",
    description: "Also write participations a relation determines, when they show a new ordering",
  },
];

const STATE_TEXT: Record<ReflowCellState, string> = {
  flow: "Flows here, so its participations add directly-follows arcs.",
  implied: "Follows from a flowing type at this activity, so it adds no arcs of its own.",
  involved: "Takes part, but no flowing type here determines it. It is kept as an annotation.",
};

/**
 * What Reflow found for a log: how many arcs vanish, and per activity and object type whether the
 * participations flow, follow from a flowing type, or are only involved.
 * Honors: colorOf, onSelect (reflowCell).
 */
export function ReflowView(props: ReflowViewProps) {
  const { data, load, controls: controlled, onControlsChange, defaultControls, ...config } = props;
  const [controls, set] = useControls(DEFAULT_REFLOW_CONTROLS, {
    controls: controlled,
    onControlsChange,
    defaultControls,
  });
  const state = useLoad(data, load, controls, ENGINE);
  const editable = onControlsChange !== undefined || load !== undefined;
  return (
    <LoadGate state={state} label="searching the flow layer">
      {(d) => (
        <ReflowBody
          {...config}
          data={d}
          controls={controls}
          set={set}
          interactive={editable}
          fixed={(k) => isFixedControl(controlled, onControlsChange, k)}
        />
      )}
    </LoadGate>
  );
}

function ReflowBody({
  data,
  controls,
  set,
  interactive,
  fixed,
  toolbarEnd,
  searchFlow,
  ...config
}: ReflowOptions &
  ViewerConfig & {
    data: ReflowSummary;
    controls: ReflowControls;
    set: (patch: Partial<ReflowControls>) => void;
    interactive: boolean;
    fixed: (k: keyof ReflowControls) => boolean;
  }) {
  const cfg = useViewerConfig(config);
  const color = (t: string) => cfg.colorOf?.("objectType", t) ?? "var(--accent-9)";
  // Ordered by the search result, so an edit does not move the rows.
  const { activities, types } = useMemo(() => {
    if (!searchFlow) return gridOrder(data);
    const flowing = new Set(searchFlow.map(([a, t]) => cellKey(a, t)));
    return gridOrder({
      ...data,
      cells: data.cells.map((c) => ({
        ...c,
        state: flowing.has(cellKey(c.activity, c.objectType)) ? "flow" : "implied",
      })),
    });
  }, [data, searchFlow]);
  const byKey = useMemo(() => new Map(data.cells.map((c) => [`${c.activity}\n${c.objectType}`, c])), [data]);
  const selected = controls.selected ? cellKey(...controls.selected) : null;
  const setSelected = (key: string | null) => {
    const cell = key ? byKey.get(key) : undefined;
    if (!key || !cell) return set({ selected: null });
    set({ selected: [cell.activity, cell.objectType] });
    cfg.onSelect?.({
      scope: "reflowCell",
      key,
      data: { activity: cell.activity, objectType: cell.objectType },
    });
  };
  const sel = selected ? byKey.get(selected) : undefined;
  const s = data.stats;
  const editable = interactive && !!searchFlow && !fixed("flow");
  const searchSet = useMemo(() => new Set(searchFlow?.map(([a, t]) => cellKey(a, t))), [searchFlow]);
  const changed = useMemo(
    () =>
      new Set(
        searchFlow
          ? data.cells
              .filter((c) => (c.state === "flow") !== searchSet.has(cellKey(c.activity, c.objectType)))
              .map((c) => cellKey(c.activity, c.objectType))
          : [],
      ),
    [data, searchFlow, searchSet],
  );
  const changedCount = changed.size;
  const requested = useMemo(() => new Set(controls.flow?.map(([a, t]) => cellKey(a, t))), [controls.flow]);
  const setFlow = (cell: ReflowCell, on: boolean) => {
    const flow = data.cells
      .filter((c) => (c === cell ? on : c.state === "flow"))
      .map((c): [string, string] => [c.activity, c.objectType]);
    set({ flow });
  };
  const saved = s.arcsRecorded > 0 ? 1 - s.arcsFlow / s.arcsRecorded : 0;

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
      <Toolbar end={toolbarEnd}>
        <OptionMenu
          label="Threshold"
          value={String(controls.theta)}
          options={THETAS}
          onChange={(v) => set({ theta: Number(v), flow: null })}
          readOnly={!interactive || fixed("theta")}
        />
        <OptionMenu
          label="Search"
          value={controls.search}
          options={SEARCHES}
          onChange={(search) => set({ search, flow: null })}
          readOnly={!interactive || fixed("search")}
        />
        <ToolbarDivider />
        <OptionMenu
          label="Add unrecorded"
          value={controls.expand ? "on" : "off"}
          options={EXPAND}
          onChange={(v) => set({ expand: v === "on", flow: null })}
          readOnly={!interactive || fixed("expand")}
        />
        {controls.flow && interactive && !fixed("flow") && (
          <>
            <ToolbarDivider />
            <Button size="1" variant="soft" color="gray" onClick={() => set({ flow: null })}>
              Back to search result
            </Button>
          </>
        )}
      </Toolbar>
      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 16 }}>
        <Flex direction="column" gap="5">
          <MetricRow>
            <Metric
              label="Arcs"
              value={
                <span>
                  <span style={{ color: "var(--gray-9)", fontWeight: 400, textDecoration: "line-through" }}>
                    {fmtInt(s.arcsRecorded)}
                  </span>{" "}
                  {fmtInt(s.arcsFlow)}
                </span>
              }
              hint={`${Math.round(saved * 100)}% fewer than the recorded log`}
              tone={saved > 0.3 ? "good" : undefined}
            />
            <Metric
              label="Orderings kept"
              value={fmtInt(s.facts)}
              hint="every one stays visible or follows"
            />
            <Metric
              label="Cells"
              value={`${s.flow} flow`}
              hint={`${s.implied} implied · ${s.involved} involved${s.added ? ` · ${s.added} added` : ""}`}
            />
            <Metric
              label="Search"
              value={s.seed ? `${s.seed[0].toUpperCase()}${s.seed.slice(1)} seed` : "Edited"}
              hint={
                !s.seed
                  ? `${changedCount} ${changedCount === 1 ? "cell" : "cells"} changed${s.repaired ? `, ${s.repaired} added by repair` : ""}`
                  : s.limitReached
                    ? "Work budget reached, so the result might not be the smallest"
                    : `${fmtInt(s.work)} work units${s.repaired ? ` · ${s.repaired} cells repaired` : ""}`
              }
              tone={s.limitReached ? "warn" : undefined}
            />
          </MetricRow>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
            <Section
              title="Cells"
              subtitle={
                editable
                  ? "One per activity and object type. Select a cell to see why it is in its state, or to move it in or out of the flow layer."
                  : "One per activity and object type. Select a cell to see why it is in its state."
              }
              style={{ flex: "1 1 520px" }}
            >
              <div style={{ overflowX: "auto" }}>
                <CellGrid
                  activities={activities}
                  types={types}
                  byKey={byKey}
                  color={color}
                  selected={selected}
                  onSelect={setSelected}
                  changed={changed}
                />
              </div>
              <Legend />
            </Section>
            <Section title="Selected cell" style={{ flex: "0 1 320px", minWidth: 260 }}>
              {sel ? (
                <Inspector
                  cell={sel}
                  color={color(sel.objectType)}
                  changed={changed.has(cellKey(sel.activity, sel.objectType))}
                  repaired={
                    !!controls.flow &&
                    sel.state === "flow" &&
                    !requested.has(cellKey(sel.activity, sel.objectType))
                  }
                  onFlowChange={editable ? (on) => setFlow(sel, on) : undefined}
                />
              ) : (
                <Text size="2" color="gray">
                  Select a cell. Only flowing cells add arcs to models of the flow log. The others can be
                  drawn on top of them as annotations.
                </Text>
              )}
            </Section>
          </div>
        </Flex>
      </div>
    </div>
  );
}

function CellGrid({
  activities,
  types,
  byKey,
  color,
  selected,
  onSelect,
  changed,
}: {
  activities: string[];
  types: string[];
  byKey: Map<string, ReflowCell>;
  color: (t: string) => string;
  selected: string | null;
  onSelect: (key: string | null) => void;
  changed: Set<string>;
}) {
  return (
    <table style={{ borderCollapse: "separate", borderSpacing: 3, fontVariantNumeric: "tabular-nums" }}>
      <thead>
        <tr>
          <th />
          {types.map((t) => (
            <th
              key={t}
              style={{ fontSize: 11.5, fontWeight: 500, color: "var(--gray-11)", padding: "0 0 4px" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <span style={{ width: 7, height: 7, borderRadius: 4, background: color(t) }} />
                {t}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {activities.map((a) => (
          <tr key={a}>
            <th
              style={{
                fontSize: 12,
                fontWeight: 500,
                color: "var(--gray-11)",
                textAlign: "left",
                whiteSpace: "nowrap",
                paddingRight: 8,
              }}
            >
              {a}
            </th>
            {types.map((t) => {
              const key = `${a}\n${t}`;
              const c = byKey.get(key);
              return (
                <td key={t}>
                  {c ? (
                    <CellButton
                      cell={c}
                      color={color(t)}
                      on={selected === key}
                      changed={changed.has(key)}
                      onClick={() => onSelect(selected === key ? null : key)}
                    />
                  ) : (
                    <div style={{ width: 84, height: 28, display: "grid", placeItems: "center" }}>
                      <span style={{ width: 4, height: 4, borderRadius: 2, background: "var(--gray-a6)" }} />
                    </div>
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CellButton({
  cell,
  color,
  on,
  changed,
  onClick,
}: {
  cell: ReflowCell;
  color: string;
  on: boolean;
  changed: boolean;
  onClick: () => void;
}) {
  const look =
    cell.state === "flow"
      ? { background: color, color: inkOn(color), border: `1px solid ${color}`, fontWeight: 600 }
      : cell.state === "implied"
        ? {
            background: `color-mix(in srgb, ${color} 14%, var(--color-panel-solid))`,
            color: `color-mix(in srgb, ${color} 65%, var(--gray-12))`,
            border: `1px solid color-mix(in srgb, ${color} 30%, transparent)`,
          }
        : {
            background: "var(--color-panel-solid)",
            color: `color-mix(in srgb, ${color} 70%, var(--gray-12))`,
            border: `1.5px dashed ${color}`,
          };
  const label =
    cell.state === "flow"
      ? fmtInt(cell.participations)
      : cell.state === "implied"
        ? `← ${cell.determinedBy?.from ?? "?"}`
        : "involved";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      aria-label={`${cell.activity}, ${cell.objectType}: ${cell.state}`}
      title={`${cell.activity} × ${cell.objectType}: ${cell.state}, ${fmtInt(cell.participations)} participations${changed ? ", changed from the search result" : ""}`}
      style={{
        all: "unset",
        boxSizing: "border-box",
        position: "relative",
        width: 84,
        height: 28,
        borderRadius: 6,
        display: "grid",
        placeItems: "center",
        fontSize: 11,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        cursor: "pointer",
        boxShadow: on ? "0 0 0 2px var(--color-panel-solid), 0 0 0 4px var(--gray-12)" : undefined,
        ...look,
      }}
    >
      {label}
      {changed && (
        <span
          style={{
            position: "absolute",
            top: 3,
            left: 3,
            width: 6,
            height: 6,
            borderRadius: 3,
            background: "var(--amber-9)",
            boxShadow: "0 0 0 1.5px var(--color-panel-solid)",
          }}
        />
      )}
      {!cell.recorded && (
        <span
          title="Added by Reflow, not recorded in the log"
          style={{ position: "absolute", top: 1, right: 4, fontSize: 10, fontWeight: 700 }}
        >
          +
        </span>
      )}
    </button>
  );
}

function Legend() {
  const swatch = (style: CSSProperties) => (
    <span style={{ width: 18, height: 12, borderRadius: 3, display: "inline-block", ...style }} />
  );
  const c = "var(--accent-9)";
  return (
    <Flex gap="4" wrap="wrap">
      {(
        [
          [swatch({ background: c }), "flow: adds arcs"],
          [
            swatch({
              background: `color-mix(in srgb, ${c} 14%, var(--color-panel-solid))`,
              border: `1px solid color-mix(in srgb, ${c} 30%, transparent)`,
            }),
            "implied: follows from a flowing type",
          ],
          [swatch({ border: `1.5px dashed ${c}` }), "involved: present, not determined"],
          [
            <span
              key="changed"
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                background: "var(--amber-9)",
                display: "inline-block",
              }}
            />,
            "changed from the search result",
          ],
        ] as const
      ).map(([sw, text]) => (
        <Text
          key={text}
          size="1"
          color="gray"
          style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
        >
          {sw}
          {text}
        </Text>
      ))}
    </Flex>
  );
}

function Inspector({
  cell,
  color,
  changed,
  repaired,
  onFlowChange,
}: {
  cell: ReflowCell;
  color: string;
  changed: boolean;
  /** In the flow layer only because repair added it. */
  repaired: boolean;
  onFlowChange?: (on: boolean) => void;
}) {
  const via = viaText(cell);
  const share = cell.determinedBy?.reconstruction.share;
  const row = (k: string, v: ReactNode) => (
    <Flex justify="between" gap="3">
      <Text size="1" color="gray">
        {k}
      </Text>
      <Text size="1" align="right">
        {v}
      </Text>
    </Flex>
  );
  return (
    <Flex
      direction="column"
      gap="2"
      style={{
        background: "var(--gray-a2)",
        border: "1px solid var(--gray-a4)",
        borderRadius: 10,
        padding: 14,
      }}
    >
      <Flex justify="between" align="center" gap="2" wrap="wrap">
        <Text size="2" weight="bold">
          {cell.activity} {"×"} {cell.objectType}
        </Text>
        <TypeChip color={color}>
          <span style={{ fontWeight: 600 }}>{cell.state}</span>
        </TypeChip>
      </Flex>
      <Text size="2">{STATE_TEXT[cell.state]}</Text>
      {row("Participations", fmtInt(cell.participations))}
      {cell.determinedBy && row("Follows from", cell.determinedBy.from)}
      {via && row("Through", via)}
      {share != null && row("Holds for", `${(share * 100).toFixed(share < 1 ? 1 : 0)}% of events`)}
      {!cell.recorded && row("Recorded", "no, added by Reflow")}
      {changed && row("Search result", cell.state === "flow" ? "not in the flow layer" : "in the flow layer")}
      {onFlowChange && (
        <Flex direction="column" gap="1" mt="1" pt="2" style={{ borderTop: "1px solid var(--gray-a4)" }}>
          <Text
            as="label"
            size="2"
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
          >
            In the flow layer
            <Switch size="1" checked={cell.state === "flow"} onCheckedChange={onFlowChange} />
          </Text>
          {repaired && (
            <Text size="1" color="gray">
              Repair added this cell, as an ordering of the log needs it to flow or be determined.
            </Text>
          )}
        </Flex>
      )}
    </Flex>
  );
}
