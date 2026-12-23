import { Flex } from "@r4pm/components/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { PiRows } from "react-icons/pi";
import { EmptyState } from "../feedback/EmptyState";
import {
  fmtInt,
  LegendItem,
  Metric,
  MetricRow,
  type Option,
  OptionMenu,
  Toolbar,
  useChartTooltip,
} from "../kit";
import { useFitText } from "../kit/fit-label";
import { useCanvasColors, useElementSize } from "../kit/hooks";
import { type EngineViewProps, LoadGate, useLoad } from "../viewer/loadable";
import { isFixedControl, useControls } from "../viewer/view-state";
import { useViewerConfig, type ViewerConfig } from "../viewer/viewer-config";

export interface LifelineEvent {
  id: string;
  activity: string;
  time_ms: number;
}

export interface Lifeline {
  id: string;
  object_type: string;
  events: number[];
}

export interface Lifelines {
  lifelines: Lifeline[];
  events: LifelineEvent[];
  /** How many objects the loaded window was taken from, shown as "of N". Without it, no hint. */
  total?: number;
}

/** Which objects the host loaded: the first, middle or last to appear, consecutive by start. */
export type LifelinesWindow = "start" | "middle" | "end";

export interface ObjectLifelinesControls {
  /** Only objects of this type; null for a share of every type. Default null. */
  objectType: string | null;
  /** Which objects the host loads. Default "middle". */
  window: LifelinesWindow;
}

export const DEFAULT_OBJECT_LIFELINES_CONTROLS: ObjectLifelinesControls = {
  objectType: null,
  window: "middle",
};

const ENGINE: readonly (keyof ObjectLifelinesControls)[] = ["objectType", "window"];

interface ObjectLifelinesOptions {
  /** The types the objects menu offers. Without them, the menu is hidden. */
  objectTypes?: string[];
}

/** Props of {@link ObjectLifelinesView}. Both {@link ObjectLifelinesControls} are engine
 *  parameters: the menus are interactive with `onControlsChange` or `load` unless pinned in
 *  `controls` without `onControlsChange`, else plain text.
 *  View-state keys: `objectType`, `window`. One `ViewStateProvider` serves one view. */
export type ObjectLifelinesViewProps = EngineViewProps<Lifelines, ObjectLifelinesControls> &
  ObjectLifelinesOptions;

const ROW_H = 16;
const LABEL_W = 150;
const ALL = "__all__";

/**
 * One row per object from its first to its last event, a dot per event. Hovering an event rings it
 * in every row it touches, so the objects that meet in one event line up.
 * Honors: colorOf, format.dateTime (or format.date).
 */
export function ObjectLifelinesView(props: ObjectLifelinesViewProps) {
  const { data, load, controls: controlled, onControlsChange, defaultControls, ...rest } = props;
  const [controls, set] = useControls(DEFAULT_OBJECT_LIFELINES_CONTROLS, {
    controls: controlled,
    onControlsChange,
    defaultControls,
  });
  const state = useLoad(data, load, controls, ENGINE);
  const editable = onControlsChange !== undefined || load !== undefined;
  return (
    <LoadGate state={state} label="loading lifelines">
      {(d) => (
        <LifelinesBody
          {...rest}
          data={d}
          controls={controls}
          set={editable ? set : undefined}
          fixed={(k) => isFixedControl(controlled, onControlsChange, k)}
        />
      )}
    </LoadGate>
  );
}

function LifelinesBody({
  data,
  objectTypes,
  controls,
  set,
  fixed,
  ...config
}: ObjectLifelinesOptions &
  ViewerConfig & {
    data: Lifelines;
    controls: ObjectLifelinesControls;
    set?: (patch: Partial<ObjectLifelinesControls>) => void;
    fixed: (k: keyof ObjectLifelinesControls) => boolean;
  }) {
  const { objectType, window: win } = controls;
  const cfg = useViewerConfig(config);
  const date = cfg.format?.dateTime ?? cfg.format?.date ?? ((ms: number) => new Date(ms).toLocaleString());
  const { ref: boxRef, size } = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paint = useCanvasColors(canvasRef);
  const width = Math.max(500, size?.width ?? 900);
  const [hover, setHover] = useState<number | null>(null);
  const { show, hide, tooltip } = useChartTooltip();
  const fitId = useFitText(11);
  const [lo, hi] = useMemo(() => {
    let a = Number.POSITIVE_INFINITY;
    let b = Number.NEGATIVE_INFINITY;
    for (const e of data.events) {
      a = Math.min(a, e.time_ms);
      b = Math.max(b, e.time_ms);
    }
    return [a, b > a ? b : a + 1];
  }, [data.events]);
  const rowsOf = useMemo(() => {
    const m = new Map<number, number[]>();
    data.lifelines.forEach((l, r) => {
      for (const e of l.events) m.set(e, [...(m.get(e) ?? []), r]);
    });
    return m;
  }, [data.lifelines]);
  const plotW = width - LABEL_W - 16;
  const height = data.lifelines.length * ROW_H + 8;
  const x = (t: number) => LABEL_W + ((t - lo) / (hi - lo)) * plotW;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const ink = paint("var(--gray-11)");
    const xAt = (t: number) => LABEL_W + ((t - lo) / (hi - lo)) * plotW;
    const highlighted = hover != null ? new Set(rowsOf.get(hover) ?? []) : null;
    ctx.font = "11px system-ui, sans-serif";
    data.lifelines.forEach((l, r) => {
      const y = r * ROW_H + ROW_H / 2 + 4;
      const evs = l.events.map((i) => data.events[i]);
      if (evs.length === 0) return;
      const typeColor = cfg.colorOf?.("objectType", l.object_type) ?? "#888";
      const dim = highlighted && !highlighted.has(r);
      ctx.globalAlpha = dim ? 0.25 : 1;
      ctx.fillStyle = ink;
      ctx.fillText(fitId(l.id, LABEL_W - 26), 18, y + 4);
      ctx.fillStyle = typeColor;
      ctx.beginPath();
      ctx.arc(8, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = typeColor;
      ctx.globalAlpha = dim ? 0.1 : 0.35;
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(xAt(evs[0].time_ms), y);
      ctx.lineTo(xAt(evs[evs.length - 1].time_ms), y);
      ctx.stroke();
      ctx.globalAlpha = dim ? 0.25 : 1;
      for (const e of evs) {
        ctx.fillStyle = cfg.colorOf?.("activity", e.activity) ?? "#3b82f6";
        ctx.beginPath();
        ctx.arc(xAt(e.time_ms), y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    });
    ctx.globalAlpha = 1;
    const ev = hover != null ? data.events[hover] : undefined;
    if (hover != null && ev) {
      const hx = xAt(ev.time_ms);
      ctx.strokeStyle = ink;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 2;
      for (const r of rowsOf.get(hover) ?? []) {
        ctx.beginPath();
        ctx.arc(hx, r * ROW_H + ROW_H / 2 + 4, 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }, [data, width, height, lo, hi, plotW, hover, rowsOf, cfg.colorOf, paint, fitId]);

  const onMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const row = Math.floor((e.clientY - r.top - 4) / ROW_H);
    const line = data.lifelines[row];
    if (!line) return leave();
    let best: number | null = null;
    let bestD = 8;
    for (const i of line.events) {
      const d = Math.abs(x(data.events[i].time_ms) - px);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best == null) return leave();
    setHover(best);
    const ev = data.events[best];
    const rows = rowsOf.get(best) ?? [];
    show(e, {
      title: ev.activity,
      rows: [
        { label: "Time", value: date(ev.time_ms) },
        { label: "Event", value: ev.id },
      ],
      footer: `${rows.length} shown object${rows.length === 1 ? "" : "s"}: ${rows
        .slice(0, 6)
        .map((r) => data.lifelines[r].id)
        .join(", ")}${rows.length > 6 ? ", ..." : ""}`,
    });
  };
  const leave = () => {
    setHover(null);
    hide();
  };
  const typeOptions: Option<string>[] = [
    { value: ALL, label: "All types", description: "Objects of any type that start at about the same time" },
    ...(objectTypes ?? []).map((t) => ({ value: t, label: t })),
  ];

  return (
    <Flex direction="column" style={{ height: "100%", minHeight: 0 }}>
      <Toolbar
        end={
          <Flex gap="3" wrap="wrap">
            {[...new Set(data.lifelines.map((l) => l.object_type))].map((t) => (
              <LegendItem key={t} color={cfg.colorOf?.("objectType", t) ?? "#888"} label={t} />
            ))}
          </Flex>
        }
      >
        {objectTypes && (
          <OptionMenu
            label="Objects"
            value={objectType ?? ALL}
            options={typeOptions}
            onChange={(v) => set?.({ objectType: v === ALL ? null : v })}
            readOnly={!set || fixed("objectType")}
          />
        )}
        <OptionMenu
          label="From"
          value={win}
          options={[
            { value: "start", label: "Start of the log", description: "The first objects to appear" },
            {
              value: "middle",
              label: "Middle of the log",
              description: "Objects that start around the middle",
            },
            { value: "end", label: "End of the log", description: "The last objects to appear" },
          ]}
          onChange={(w) => set?.({ window: w })}
          readOnly={!set || fixed("window")}
        />
      </Toolbar>
      {data.lifelines.length === 0 ? (
        <EmptyState
          icon={<PiRows />}
          title="No objects with events"
          description="Pick another object type."
        />
      ) : (
        <>
          <div style={{ padding: "16px 16px 8px" }}>
            <MetricRow>
              <Metric
                label="Objects shown"
                value={fmtInt(data.lifelines.length)}
                hint={data.total != null ? `of ${fmtInt(data.total)}, consecutive by start` : undefined}
              />
              <Metric label="Events" value={fmtInt(data.events.length)} />
              <Metric
                label="From"
                value={new Date(lo).toLocaleDateString()}
                hint={`to ${new Date(hi).toLocaleDateString()}`}
              />
            </MetricRow>
          </div>
          <div
            ref={boxRef}
            style={{ flex: 1, minHeight: 0, overflow: "auto", position: "relative", padding: "0 0 16px" }}
          >
            <canvas
              ref={canvasRef}
              style={{ width, height, display: "block" }}
              onMouseMove={onMove}
              onMouseLeave={leave}
            />
            {tooltip}
          </div>
        </>
      )}
    </Flex>
  );
}
