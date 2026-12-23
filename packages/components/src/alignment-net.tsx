import { VariantSelect } from "./shared/VariantSelect";
import { Badge, Text } from "@r4pm/components/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ControlsProps } from "./viewer/loadable";
import { isFixedControl, useControls } from "./viewer/view-state";
import { type MoveKind, MoveGlyphIcon, resolveMove } from "./shared/TraceAlignmentStrip";
import { MOVE_TERMS, moveColor } from "./shared/move-terms";
import { AlignmentStrip } from "./shared/AlignmentStrip";
import { RankedBarList } from "./shared/RankedBarList";
import { useViewerConfig, ViewerConfigProvider, type ViewerProps } from "./viewer/viewer-config";
import { colorToHex } from "./dfg/util/colors";
import { Bar, fmtInt, Metric, MetricRow, type Option, scoreTone, Section, Segmented } from "./kit";
import { PetriNetViewer, type PetriNet, type PetriNetOverlay, type SvgBox } from "./petri-net";
import {
  type AlignmentAggregate,
  aggregateAlignments,
  type LogAlignments,
  type PrecisionSummary,
  type VariantAlignmentResult,
} from "./shared/alignment-types";
import { TransitionLabel } from "./petri/editor/helpers/transition-label";
import type { ElementStyle } from "./viz";

// deviation rate = model_fires / (sync_fires + model_fires):
// 0 = always conforming, 1 = always a model-only insertion.

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Deviations take the colors of their moves everywhere, never the green-amber-red of the scores.
const SYNC_RGB = hexToRgb(moveColor("sync"));
const MODEL_RGB = hexToRgb(moveColor("model"));

const rgb = (c: Rgb) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const rgba = (c: Rgb, a: number) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
const byteHex = (v: number) => Math.round(v).toString(16).padStart(2, "0");
/** `#rrggbb`, or `#rrggbbaa` with `alpha`: colors the SVG export can carry. */
const hex = (c: Rgb, alpha?: number) =>
  `#${c.map(byteHex).join("")}${alpha === undefined ? "" : byteHex(alpha * 255)}`;

const DIMMED: ElementStyle = { opacity: 0.35 };

/** A silent (invisible) transition has no label; deviation rate is meaninglessly 1; skip it. */
function isSilent(net: PetriNet, transitionId: string): boolean {
  const label = net.transitions.find((t) => t.id === transitionId)?.label;
  return !label || label === "";
}

function displayLabel(net: PetriNet, transitionId: string): string {
  const label = net.transitions.find((t) => t.id === transitionId)?.label;
  return label && label !== "" ? label : "τ";
}

interface DeviationRow {
  id: string;
  label: string;
  sync: number;
  model: number;
  total: number;
  ratio: number;
}

function deviationRows(net: PetriNet, aggregated: AlignmentAggregate): DeviationRow[] {
  const rows: DeviationRow[] = [];
  for (const { id } of net.transitions) {
    if (isSilent(net, id)) continue;
    const stats = aggregated.transition_stats[id];
    if (!stats) continue;
    const total = stats.sync_fires + stats.model_fires;
    if (total === 0) continue;
    rows.push({
      id,
      label: displayLabel(net, id),
      sync: stats.sync_fires,
      model: stats.model_fires,
      total,
      ratio: stats.model_fires / total,
    });
  }
  rows.sort((a, b) => b.ratio - a.ratio || b.model - a.model);
  return rows;
}

/** Fires of one transition: in sync with an event, or without one (model moves). */
interface Moves {
  sync: number;
  model: number;
}

/** A thin stacked bar of `m`, ProM style. */
function MovesBar({ m, style }: { m: Moves; style?: React.CSSProperties }) {
  const total = m.sync + m.model;
  if (total === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        height: 5,
        borderRadius: 3,
        overflow: "hidden",
        background: "var(--gray-a4)",
        ...style,
      }}
    >
      {(["sync", "model"] as const).map((k) =>
        m[k] > 0 ? (
          <div key={k} style={{ width: `${(m[k] / total) * 100}%`, background: moveColor(k) }} />
        ) : null,
      )}
    </div>
  );
}

/** `MovesBar` for the exported image, at the bottom of a transition's `box`. */
function movesBarSvg(m: Moves, box: SvgBox, clipId: string): string {
  const total = m.sync + m.model;
  if (total === 0) return "";
  const x = box.x + 6;
  const width = box.width - 12;
  const y = box.y + box.height - 10;
  let at = x;
  const parts = (["sync", "model"] as const)
    .filter((k) => m[k] > 0)
    .map((k) => {
      const w = (m[k] / total) * width;
      const rect = `<rect x="${at.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="5" fill="${moveColor(k)}"/>`;
      at += w;
      return rect;
    });
  return `<clipPath id="${clipId}"><rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${width.toFixed(2)}" height="5" rx="2.5"/></clipPath><g clip-path="url(#${clipId})">${parts.join("")}</g>`;
}

/** The counts of a transition and its activity, shown while the pointer is over the transition.
 *  Rendered into the themed root, so that later nodes of the net do not cover it. */
function MovesCard({
  label,
  m,
  extra,
  shared,
  children,
}: {
  label: string;
  m: Moves;
  extra: number;
  shared: boolean;
  children: React.ReactNode;
}) {
  const [at, setAt] = useState<{ rect: DOMRect; root: Element } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // The node's drag handle lies above the content, so the pointer is tracked on the node itself.
  useEffect(() => {
    const node = ref.current?.closest(".react-flow__node");
    if (!node) return;
    const enter = () =>
      setAt({ rect: node.getBoundingClientRect(), root: node.closest(".radix-themes") ?? document.body });
    const leave = () => setAt(null);
    node.addEventListener("mouseenter", enter);
    node.addEventListener("mouseleave", leave);
    return () => {
      node.removeEventListener("mouseenter", enter);
      node.removeEventListener("mouseleave", leave);
    };
  }, []);
  const fires = m.sync + m.model;
  const row = (kind: MoveKind, n: number, of = "") => (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <span style={{ color: moveColor(kind), display: "inline-flex" }}>
        <MoveGlyphIcon kind={kind} size={11} />
      </span>
      <span style={{ flex: 1 }}>{MOVE_TERMS[kind].name}</span>
      <span style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{fmtInt(n)}</span>
      <span style={{ color: "var(--gray-10)", minWidth: 112 }}>{of}</span>
    </div>
  );
  return (
    <div ref={ref} style={{ position: "absolute", inset: 0 }}>
      {children}
      {at &&
        createPortal(
          <div
            style={{
              position: "fixed",
              top: at.rect.bottom + 8,
              left: at.rect.left + at.rect.width / 2,
              transform: "translateX(-50%)",
              width: 260,
              padding: "6px 10px",
              borderRadius: 8,
              background: "var(--color-panel-solid)",
              boxShadow: "var(--shadow-4)",
              color: "var(--gray-12)",
              fontSize: 12,
              display: "flex",
              flexDirection: "column",
              gap: 3,
              zIndex: 1000,
              pointerEvents: "none",
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: 2 }}>{label}</div>
            {row("sync", m.sync, `of ${fmtInt(fires)} executions`)}
            {row("model", m.model, `of ${fmtInt(fires)} executions`)}
            {extra > 0 &&
              (shared
                ? row("log", extra, "label is shared")
                : row("log", extra, `of ${fmtInt(m.sync + extra)} events`))}
            {extra > 0 && shared && (
              <div style={{ color: "var(--gray-10)", fontSize: 11 }}>
                More than one transition has this label, so its extra events show on none of them.
              </div>
            )}
          </div>,
          at.root,
        )}
    </div>
  );
}

const roundPct = (x: number) => `${Math.round(x * 100)}%`;

/** The extra events of a transition's activity, as a thin pill on its top edge, filled by their
 *  share of the activity's events. */
function ExtraChip({ share }: { share: number }) {
  const c = moveColor("log");
  return (
    <span
      style={{
        position: "absolute",
        top: -4,
        right: 8,
        width: 22,
        height: 6,
        borderRadius: 3,
        overflow: "hidden",
        background: "var(--color-panel-solid)",
        // An inset shadow, not a border: a background under a border would leave a gap at the corners.
        boxShadow: `inset 0 0 0 1px ${c}`,
        pointerEvents: "none",
      }}
    >
      <span style={{ display: "block", height: "100%", width: roundPct(share), background: c }} />
    </span>
  );
}

/** `ExtraChip` for the exported image. */
function extraChipSvg(share: number, box: SvgBox): string {
  const width = 22;
  const x = box.x + box.width - 8 - width;
  const y = box.y - 4;
  const id = `extra-${x.toFixed(0)}-${y.toFixed(0)}`;
  const c = moveColor("log");
  const rect = (w: number, attrs: string) =>
    `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="6" ${attrs}/>`;
  return `<clipPath id="${id}">${rect(width, 'rx="3"')}</clipPath>${rect(width, 'rx="3" fill="#ffffff"')}${rect(width * share, `fill="${c}" clip-path="url(#${id})"`)}${rect(width, `rx="3" fill="none" stroke="${c}"`)}`;
}

/**
 * Overlay putting each labeled transition's fires on it as a bar (ProM style): in sync, or skipped
 * by the log. A transition without missing events is outlined in the sync color, one with missing
 * events in the model move color, filled more strongly the larger their share. Extra events (log
 * moves) belong to an activity, not a transition, so they show as a chip only on the one transition
 * with that label. Transitions no trace reached are dimmed.
 */
function buildAggregateOverlay(net: PetriNet, aggregated: AlignmentAggregate): PetriNetOverlay {
  const transitionStyle: Record<string, ElementStyle> = {};
  const moves: Record<string, Moves> = {};
  const extra: Record<string, number> = {};
  const shared: Record<string, boolean> = {};
  const transitionsWith = new Map<string, number>();
  for (const { label } of net.transitions)
    if (label) transitionsWith.set(label, (transitionsWith.get(label) ?? 0) + 1);
  for (const { id, label } of net.transitions) {
    const stats = aggregated.transition_stats[id];
    const total = stats ? stats.sync_fires + stats.model_fires : 0;
    if (total === 0) {
      transitionStyle[id] = DIMMED;
      continue;
    }
    if (isSilent(net, id) || !label) continue;
    const m = { sync: stats.sync_fires, model: stats.model_fires };
    moves[id] = m;
    extra[id] = aggregated.log_move_counts[label] ?? 0;
    shared[id] = transitionsWith.get(label) !== 1;
    const share = m.model / (m.sync + m.model);
    const c = share === 0 ? SYNC_RGB : hexToRgb(moveColor("model"));
    transitionStyle[id] = { stroke: hex(c), stroke_width: 2, fill: hex(c, 0.06 + 0.3 * share) };
  }
  return {
    transition: (t) => {
      const elementStyle = transitionStyle[t.id];
      const m = moves[t.id];
      const label = t.label ?? "";
      const chip = m && !shared[t.id] ? extra[t.id] : 0;
      const chipShare = chip > 0 ? chip / (m.sync + chip) : 0;
      return {
        elementStyle,
        style: elementStyle?.fill ? { fontWeight: 600 } : undefined,
        renderContent: m
          ? () => (
              <MovesCard label={label} m={m} extra={extra[t.id]} shared={shared[t.id]}>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    height: "100%",
                  }}
                >
                  <TransitionLabel label={label} marginBottom={6} />
                </div>
                <MovesBar m={m} style={{ position: "absolute", left: 6, right: 6, bottom: 5 }} />
                {chip > 0 && <ExtraChip share={chipShare} />}
              </MovesCard>
            )
          : undefined,
        exportDecoration: m
          ? (box) =>
              movesBarSvg(m, box, `moves-${t.id.replace(/[^\w-]/g, "_")}`) +
              (chip > 0 ? extraChipSvg(chipShare, box) : "")
          : undefined,
      };
    },
  };
}

/** Activities whose events the model could not follow at all: no transition carries their label. */
function missingActivities(net: PetriNet, aggregated: AlignmentAggregate): [string, number][] {
  const labels = new Set(net.transitions.map((t) => t.label).filter(Boolean));
  return Object.entries(aggregated.log_move_counts)
    .filter(([a, n]) => n > 0 && !labels.has(a))
    .sort((a, b) => b[1] - a[1]);
}

/** The move colors, with the icons the alignment strips mark each move with. */
function MovesLegend() {
  const item = (kind: MoveKind) => (
    <span
      key={kind}
      title={MOVE_TERMS[kind].explain("case")}
      style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: "help" }}
    >
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 22,
          height: 22,
          borderRadius: 6,
          color: moveColor(kind),
          background: `var(--${MOVE_TERMS[kind].color}-a3)`,
          border: `1.5px solid ${moveColor(kind)}`,
        }}
      >
        <MoveGlyphIcon kind={kind} size={13} />
      </span>
      <Text size="2">{MOVE_TERMS[kind].name}</Text>
      <Text size="2" color="gray">
        ({MOVE_TERMS[kind].term})
      </Text>
    </span>
  );
  return (
    <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "center" }}>
      {(["sync", "model", "log"] as const).map(item)}
    </div>
  );
}

const ESCAPE = hexToRgb(colorToHex("amber"));
const END_LABEL = "(stop)";
const activityName = (a: string | null | undefined) => a ?? END_LABEL;

/** Overlay marking each transition by how much never-taken behavior it allows, in amber. */
function buildPrecisionOverlay(net: PetriNet, precision: PrecisionSummary): PetriNetOverlay {
  const weightOf = new Map(precision.by_activity.map((a) => [a.activity ?? null, a.weight]));
  const max = Math.max(1, ...precision.by_activity.map((a) => a.weight));
  return {
    transition: (t) => {
      const label = net.transitions.find((x) => x.id === t.id)?.label;
      const w = label ? weightOf.get(label) : undefined;
      if (!w) return { elementStyle: DIMMED };
      const share = w / Math.max(1, precision.weighted_escaping);
      const elementStyle: ElementStyle = {
        stroke: hex(ESCAPE),
        stroke_width: 1 + 3 * (w / max),
        fill: hex(ESCAPE, 0.1 + 0.4 * (w / max)),
        extra_label: `escapes ${pct(share)}`,
      };
      return { elementStyle, style: { fontWeight: 600 } };
    },
  };
}

const Step = ({ name, escaping }: { name: string; escaping?: boolean }) => (
  <span
    style={{
      display: "inline-block",
      maxWidth: 150,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      verticalAlign: "bottom",
      padding: "1px 7px",
      borderRadius: 999,
      fontSize: 11.5,
      lineHeight: "18px",
      background: escaping ? "var(--amber-a4)" : "var(--gray-a3)",
      color: escaping ? "var(--amber-12)" : "var(--gray-11)",
      fontWeight: escaping ? 600 : 400,
      border: escaping ? "1px solid var(--amber-a7)" : "1px solid transparent",
    }}
    title={name}
  >
    {name}
  </span>
);

function PrecisionPanel({ precision }: { precision: PrecisionSummary }) {
  const maxActivity = Math.max(1, ...precision.by_activity.map((a) => a.weight));
  const edges = precision.top_edges.slice(0, 20);
  const maxEdge = Math.max(1, ...edges.map((e) => e.weight));
  const p = precision.precision;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <MetricRow>
        <Metric
          label="Precision"
          value={pct(p)}
          tone={scoreTone(p)}
          hint={precision.search_limit_reached ? "approximate: a search limit was hit" : "escaping edges"}
        />
        <Metric label="States" value={fmtInt(precision.num_states)} hint="reached by the log" />
      </MetricRow>
      <Text size="1" color="gray">
        Where the model allows a step that no trace takes in the same state. Marked amber on the net.
      </Text>
      {precision.by_activity.length === 0 ? (
        <Text size="2" color="green">
          The model allows nothing the log does not do.
        </Text>
      ) : (
        <>
          <Section title="Allowed but never taken" subtitle="Share of all escaping behavior">
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {precision.by_activity.map((a) => {
                const share = a.weight / Math.max(1, precision.weighted_escaping);
                return (
                  <Bar
                    key={activityName(a.activity)}
                    value={a.weight / maxActivity}
                    color="var(--amber-9)"
                    label={activityName(a.activity)}
                    hint={pct(share)}
                  />
                );
              })}
            </div>
          </Section>
          <Section
            title="Heaviest escaping edges"
            subtitle="The state, given by its last steps, and the allowed step that no trace contains"
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {edges.map((e, i) => (
                <div
                  key={i}
                  style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}
                  title={`State after ${e.prefix_len} steps, reached by ${fmtInt(e.weight)} traces`}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, rowGap: 4 }}>
                    <Text size="1" color="gray">
                      {e.prefix_len === 0 ? "At the start" : "After"}
                    </Text>
                    {e.prefix_len > e.prefix_tail.length && (
                      <Text size="1" color="gray">
                        ...
                      </Text>
                    )}
                    {e.prefix_tail.map((s, k) => (
                      <Step key={k} name={activityName(s)} />
                    ))}
                    <Text size="1" style={{ color: "var(--amber-11)" }}>
                      →
                    </Text>
                    <Step name={activityName(e.escaping)} escaping />
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Bar value={e.weight / maxEdge} height={3} color="var(--amber-8)" style={{ flex: 1 }} />
                    <Text
                      size="1"
                      color="gray"
                      style={{ fontVariantNumeric: "tabular-nums", minWidth: 64, textAlign: "right" }}
                    >
                      {fmtInt(e.weight)} traces
                    </Text>
                  </div>
                </div>
              ))}
            </div>
          </Section>
        </>
      )}
    </div>
  );
}

/** A transition that fired while replaying a variant's alignment. */
interface FiredTransition {
  order: number;
  transitionId: string;
  kind: "sync" | "model";
  label: string | null;
}

const SYNC_HEX = moveColor("sync");
const MODEL_HEX = moveColor("model");

function firedTransitions(variant: VariantAlignmentResult, net: PetriNet): FiredTransition[] {
  if (!("Ok" in variant.result)) return [];
  const fired: FiredTransition[] = [];
  for (const move of variant.result.Ok.moves) {
    let transitionId: string | undefined;
    let kind: "sync" | "model" | undefined;
    if ("SyncMove" in move) {
      transitionId = move.SyncMove.transition;
      kind = "sync";
    } else if ("ModelMove" in move) {
      transitionId = move.ModelMove.transition;
      kind = "model";
    }
    if (transitionId && kind) {
      fired.push({
        order: fired.length + 1,
        transitionId,
        kind,
        label: net.transitions.find((t) => t.id === transitionId)?.label ?? null,
      });
    }
  }
  return fired;
}

/** Highlight one variant's fired transitions (colored by kind, numbered by step), dim untouched. */
function buildVariantOverlay(net: PetriNet, fired: FiredTransition[]): PetriNetOverlay {
  const transitionStyle: Record<string, ElementStyle> = {};
  const ringColor: Record<string, string> = {};
  const firedIds = new Set(fired.map((f) => f.transitionId));

  for (const { id } of net.transitions) {
    if (!firedIds.has(id)) transitionStyle[id] = DIMMED;
  }

  const seen = new Set<string>();
  for (const f of fired) {
    if (seen.has(f.transitionId)) continue;
    seen.add(f.transitionId);
    const color = f.kind === "sync" ? SYNC_HEX : MODEL_HEX;
    const orders = fired.filter((x) => x.transitionId === f.transitionId).map((x) => x.order);
    transitionStyle[f.transitionId] = {
      stroke: color,
      stroke_width: 3,
      // A silent transition is a slim bar with no room for a line of text.
      extra_label: f.label ? orders.map((o) => `#${o}`).join(" ") : undefined,
    };
    ringColor[f.transitionId] = color;
  }

  return {
    transition: (t) => {
      const ring = ringColor[t.id];
      return {
        elementStyle: transitionStyle[t.id],
        style: ring ? { boxShadow: `0 0 0 2px ${ring}55`, fontWeight: 600 } : undefined,
      };
    },
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <span className="r4pm-eyebrow">{children}</span>;
}

function DeviationBarRow({
  label,
  ratio,
  model,
  total,
}: Pick<DeviationRow, "label" | "ratio" | "model" | "total">) {
  const c = MODEL_RGB;

  const { colorOf } = useViewerConfig({});
  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "2px 8px 2px 6px",
        borderRadius: 6,
        height: 28,
      }}
    >
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: 0,
          top: 3,
          bottom: 3,
          width: `${ratio * 100}%`,
          borderRadius: 6,
          background: rgba(c, 0.18),
          pointerEvents: "none",
        }}
      />
      <span
        style={{
          position: "relative",
          width: 8,
          height: 8,
          borderRadius: 2,
          flexShrink: 0,
          background: colorOf?.("activity", label),
        }}
      />
      <span
        className="truncate"
        style={{
          position: "relative",
          flex: 1,
          minWidth: 0,
          fontSize: 12,
          fontWeight: 500,
          color: "var(--gray-12)",
          fontStyle: label === "τ" ? "italic" : undefined,
        }}
      >
        {label}
      </span>
      <span
        className="tabular-nums"
        style={{ position: "relative", fontSize: 12, color: "var(--gray-10)", flexShrink: 0 }}
      >
        {model}/{total}
      </span>
      <span
        className="tabular-nums"
        style={{
          position: "relative",
          fontSize: 12,
          color: rgb(c),
          flexShrink: 0,
          minWidth: 28,
          textAlign: "right",
          fontWeight: 600,
        }}
      >
        {(ratio * 100).toFixed(0)}%
      </span>
    </div>
  );
}

const logMoveColor = () => moveColor("log");

function AggregatedPanel({ data }: { data: LogAlignments & { aggregated: AlignmentAggregate } }) {
  const rows = useMemo(() => deviationRows(data.net, data.aggregated), [data.net, data.aggregated]);
  const logMoves = useMemo(
    () => Object.entries(data.aggregated.log_move_counts).sort((a, b) => b[1] - a[1]),
    [data.aggregated],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {data.fitness && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <MetricRow>
            <Metric
              label="Trace fitness"
              value={pct(data.fitness.average_fitness)}
              progress={data.fitness.average_fitness}
              tone={scoreTone(data.fitness.average_fitness)}
            />
            <Metric
              label="Fitting traces"
              value={pct(data.fitness.perfectly_fitting_frac)}
              progress={data.fitness.perfectly_fitting_frac}
              tone={scoreTone(data.fitness.perfectly_fitting_frac)}
            />
            {data.precision && (
              <Metric
                label="Precision"
                value={pct(data.precision.precision)}
                progress={data.precision.precision}
                tone={scoreTone(data.precision.precision)}
              />
            )}
          </MetricRow>
          <Text size="1" color="gray">
            {data.aggregated.total_traces.toLocaleString("en")} traces · cost{" "}
            {data.fitness.total_costs.toLocaleString("en")}
          </Text>
        </div>
      )}

      <Section
        title="Missing events (model moves)"
        subtitle="Share of executions without a matching event, by transition"
      >
        {rows.length === 0 ? (
          <Text size="1" color="gray">
            No transitions fired.
          </Text>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {rows.map((r) => (
              <DeviationBarRow key={r.id} label={r.label} ratio={r.ratio} model={r.model} total={r.total} />
            ))}
          </div>
        )}
      </Section>

      {logMoves.length > 0 && (
        <Section
          title="Extra events (log moves)"
          subtitle="Events the model does not allow at that point, by activity"
        >
          <RankedBarList items={Object.fromEntries(logMoves)} scope="activity" colorOf={logMoveColor} />
        </Section>
      )}
    </div>
  );
}

interface VariantPanelProps {
  data: LogAlignments;
  selectedIdx: number;
  onSelect: (idx: number) => void;
  selectFixed: boolean;
  variantsByFreq: Array<{ variant: VariantAlignmentResult; idx: number }>;
}

function VariantPanel({ data, selectedIdx, onSelect, selectFixed, variantsByFreq }: VariantPanelProps) {
  const selected = data.variant_alignments[selectedIdx];
  const cost = selected && "Ok" in selected.result ? selected.result.Ok.cost : null;
  const errored = selected ? "Err" in selected.result : false;

  const resolvedMoves = useMemo(
    () =>
      selected && "Ok" in selected.result
        ? selected.result.Ok.moves.map((m) => resolveMove(m, selected.activities, data.net))
        : [],
    [selected, data.net],
  );

  const selectedPos = variantsByFreq.findIndex((v) => v.idx === selectedIdx);
  const options = useMemo(
    () =>
      variantsByFreq.map(({ variant }) => ({
        activities: variant.activities,
        cases: variant.frequency,
        note: "Ok" in variant.result ? `cost ${variant.result.Ok.cost}` : "unaligned",
      })),
    [variantsByFreq],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <SectionLabel>Variant · by frequency</SectionLabel>
        <VariantSelect
          variants={options}
          value={selectedPos >= 0 ? selectedPos : null}
          onChange={(i) => onSelect(variantsByFreq[i].idx)}
          disabled={selectFixed}
        />
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text size="2" weight="bold" style={{ color: "var(--gray-11)" }}>
          Cost
        </Text>
        {errored ? (
          <Badge color="red" size="1">
            unaligned
          </Badge>
        ) : (
          <Badge color={cost === 0 ? "green" : "gray"} size="1">
            {cost}
          </Badge>
        )}
        <span style={{ marginLeft: "auto", display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: SYNC_HEX, flexShrink: 0 }} />
            <Text size="1" color="gray">
              sync
            </Text>
          </span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: MODEL_HEX, flexShrink: 0 }} />
            <Text size="1" color="gray">
              model-only
            </Text>
          </span>
        </span>
      </div>

      {resolvedMoves.length > 0 && !errored && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <SectionLabel>Alignment</SectionLabel>
          <AlignmentStrip moves={resolvedMoves} exportKey="alignment" />
        </div>
      )}

      {errored && selected && "Err" in selected.result && (
        <Text size="1" color="red">
          {JSON.stringify(selected.result.Err)}
        </Text>
      )}
    </div>
  );
}

export type AlignmentNetMode = "aggregated" | "variant" | "precision";
type Mode = AlignmentNetMode;
const MODES: Option<Mode>[] = [
  { value: "aggregated", label: "Fitness" },
  { value: "variant", label: "By variant" },
  { value: "precision", label: "Precision" },
];

/** The analysis shown by the alignment net viewer. Also its view-state keys. */
export interface AlignmentNetControls {
  /** Fitness colors transitions by deviation rate, "variant" replays one variant's alignment,
   *  "precision" (with `precision` data) marks behavior the log never takes. Default
   *  "aggregated". */
  mode: AlignmentNetMode;
  /** The replayed variant, an index into `variant_alignments`; null for the most frequent.
   *  Default null. */
  variant: number | null;
}

export const DEFAULT_ALIGNMENT_NET_CONTROLS: AlignmentNetControls = { mode: "aggregated", variant: null };

/** Props of {@link AlignmentNetViewer}. The config (`colorOf`, `viz`, `onSelect`, ...) reaches the
 *  Petri net and the panels. View-state keys: `mode`, `variant`. One `ViewStateProvider` serves one
 *  view. */
export interface AlignmentNetViewerProps
  extends ViewerProps<LogAlignments>,
    ControlsProps<AlignmentNetControls> {
  /** Show the side panel (mode switch, statistics, variant list). Default true. */
  panel?: boolean;
}

/** Petri net + analysis sidebar: fitness colors transitions by deviation rate, by-variant replays one trace's alignment path, precision marks the behavior the log never takes.
 *  Honors: colorOf, alignmentStyle, onSelect (transition, place), actions, onElementContextMenu, viz. */
export function AlignmentNetViewer({
  data: input,
  controls: controlled,
  onControlsChange,
  defaultControls,
  panel = true,
  ...config
}: AlignmentNetViewerProps) {
  const cfg = useViewerConfig(config);
  const data = useMemo<LogAlignments & { aggregated: AlignmentAggregate }>(
    () => ({ ...input, aggregated: input.aggregated ?? aggregateAlignments(input.variant_alignments) }),
    [input],
  );
  const [controls, set] = useControls(DEFAULT_ALIGNMENT_NET_CONTROLS, {
    controls: controlled,
    onControlsChange,
    defaultControls,
  });
  const { mode } = controls;
  const setMode = (mode: Mode) => set({ mode });

  const aggregateOverlay = useMemo(
    () => buildAggregateOverlay(data.net, data.aggregated),
    [data.net, data.aggregated],
  );

  const variantsByFreq = useMemo(
    () =>
      data.variant_alignments
        .map((variant, idx) => ({ variant, idx }))
        .sort((a, b) => b.variant.frequency - a.variant.frequency),
    [data.variant_alignments],
  );

  const variantIdx = controls.variant ?? variantsByFreq[0]?.idx ?? 0;
  const setVariantIdx = (variant: number) => set({ variant });
  const selectedVariant = data.variant_alignments[variantIdx];
  const fired = useMemo(
    () => (selectedVariant ? firedTransitions(selectedVariant, data.net) : []),
    [selectedVariant, data.net],
  );
  const variantOverlay = useMemo(() => buildVariantOverlay(data.net, fired), [fired, data.net]);

  const precisionOverlay = useMemo(
    () => (data.precision ? buildPrecisionOverlay(data.net, data.precision) : undefined),
    [data.net, data.precision],
  );
  const shownMode = mode === "precision" && !data.precision ? "aggregated" : mode;
  const missing = useMemo(() => missingActivities(data.net, data.aggregated), [data.net, data.aggregated]);
  const overlay =
    shownMode === "precision"
      ? precisionOverlay
      : shownMode === "aggregated"
        ? aggregateOverlay
        : variantOverlay;

  return (
    <ViewerConfigProvider value={cfg}>
      <div className="flex flex-col sm:flex-row" style={{ width: "100%", height: "100%", minHeight: 256 }}>
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <PetriNetViewer data={data.net} overlay={overlay} />
          </div>
          {shownMode === "aggregated" && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                padding: "8px 12px",
                borderTop: "1px solid var(--gray-a4)",
              }}
            >
              <MovesLegend />
              {missing.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  <Text size="2" weight="medium" style={{ color: `var(--${MOVE_TERMS.log.color}-11)` }}>
                    Not in the model:
                  </Text>
                  {missing.map(([a, n]) => (
                    <Badge key={a} color={MOVE_TERMS.log.color} variant="soft" size="2">
                      {a} · {fmtInt(n)}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {panel && (
          <div
            className="min-h-0 flex-1 border-t border-[var(--gray-4)] sm:w-1/3 sm:flex-none sm:shrink-0 sm:border-t-0 sm:border-l"
            style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}
          >
            <div
              style={{
                padding: "8px 12px",
                borderBottom: "1px solid var(--gray-4)",
                flexShrink: 0,
              }}
            >
              <Segmented
                value={shownMode}
                options={data.precision ? MODES : MODES.filter((m) => m.value !== "precision")}
                onChange={setMode}
                readOnly={isFixedControl(controlled, onControlsChange, "mode")}
                fill
                aria-label="Analysis"
              />
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: "12px 12px 16px" }}>
              {shownMode === "precision" && data.precision ? (
                <PrecisionPanel precision={data.precision} />
              ) : shownMode === "aggregated" ? (
                <AggregatedPanel data={data} />
              ) : (
                <VariantPanel
                  data={data}
                  selectedIdx={variantIdx}
                  onSelect={setVariantIdx}
                  selectFixed={isFixedControl(controlled, onControlsChange, "variant")}
                  variantsByFreq={variantsByFreq}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </ViewerConfigProvider>
  );
}
