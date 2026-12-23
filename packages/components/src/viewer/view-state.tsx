import type { ControlsProps } from "./loadable";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

/** Host-provided bag of persisted viewer display settings + a writer; with no provider,
 *  {@link useViewSetting} degrades to plain `useState`. */
interface ViewStateContextValue {
  viewState: Record<string, unknown> | undefined;
  /** Merges into the latest state, including writes the host has not echoed back yet. */
  setKey: ((key: string, value: unknown) => void) | undefined;
  /** Latest value of `key`, including not yet echoed writes. */
  latest: (key: string) => unknown;
}

const ViewStateContext = createContext<ViewStateContextValue>({
  viewState: undefined,
  setKey: undefined,
  latest: () => undefined,
});

/**
 * Host-held display state of ONE view (one provider serves one view; views sharing a bag read each
 * other's keys). The keys are the field names of the view's Controls type, listed in its JSDoc, e.g.
 * `<ViewStateProvider<DfgControls> viewState={saved} onViewStateChange={save}>`. A composite view
 * (one that renders others on the same bag) types its state as the intersection of theirs. The
 * values are JSON-safe.
 */
export function ViewStateProvider<S extends object = Record<string, unknown>>({
  viewState: typedViewState,
  onViewStateChange: typedOnChange,
  children,
}: {
  viewState?: Partial<S>;
  onViewStateChange?: (next: Partial<S>) => void;
  children: ReactNode;
}) {
  const viewState = typedViewState as Record<string, unknown> | undefined;
  const onViewStateChange = typedOnChange as ((next: Record<string, unknown>) => void) | undefined;
  // Two setters in one handler (e.g. pick a variant, clear its case) both run before the host
  // re-renders. Spreading the rendered `viewState` would let the second drop the first.
  const pending = useRef(viewState);
  const seen = useRef(viewState);
  if (seen.current !== viewState) {
    seen.current = viewState;
    pending.current = viewState;
  }
  const value = useMemo<ViewStateContextValue>(
    () => ({
      viewState,
      setKey: onViewStateChange
        ? (key, v) => {
            pending.current = { ...pending.current, [key]: v };
            onViewStateChange(pending.current);
          }
        : undefined,
      latest: (key) => pending.current?.[key],
    }),
    [viewState, onViewStateChange],
  );
  return <ViewStateContext.Provider value={value}>{children}</ViewStateContext.Provider>;
}

/** Drop-in for `useState(initial)` that persists in the host view-state when one is provided. */
export function useViewSetting<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const { viewState, setKey, latest } = useContext(ViewStateContext);
  const [local, setLocal] = useState<T>(() => (viewState?.[key] as T | undefined) ?? initial);
  if (!setKey) return [local, setLocal];
  const value = (viewState?.[key] as T | undefined) ?? initial;
  const set: Dispatch<SetStateAction<T>> = (next) => {
    const prev = (latest(key) as T | undefined) ?? initial;
    setKey(key, typeof next === "function" ? (next as (prev: T) => T)(prev) : next);
  };
  return [value, set];
}

/**
 * The state of a view with typed controls: each field present (not `undefined`) in `controls` is
 * controlled by the host, each other field lives in the view state (see {@link ViewStateProvider};
 * plain local state without one). A field of `defaultControls` is the start value of a field the
 * view state does not hold; it is read on the first render only. Fields in `transient` (e.g., a
 * playback time) are never read from or written to the view state. `onControlsChange` receives the
 * full merged object on every change; an update that changes nothing is dropped. `base` must have
 * every field, and `transient` must be stable.
 */
export function useControls<C extends object>(
  base: C,
  { controls, onControlsChange, defaultControls }: ControlsProps<C> = {},
  transient: readonly (keyof C)[] = NONE,
): [C, (patch: Partial<C> | ((prev: C) => Partial<C>)) => void] {
  const [defaults] = useState<C>(() => ({ ...base, ...pickDefined(base, defaultControls) }));
  const { viewState, setKey } = useContext(ViewStateContext);
  const [local, setLocal] = useState<Partial<C>>(() => pickDefined(defaults, viewState, transient));
  const stored = useMemo(
    () =>
      setKey ? { ...pickDefined(defaults, viewState, transient), ...pickOnly(local, transient) } : local,
    [setKey, defaults, viewState, transient, local],
  );
  const merged = useMemo(
    () => ({ ...defaults, ...pickDefined(defaults, stored), ...pickDefined(defaults, controls) }) as C,
    [defaults, stored, controls],
  );
  // Two updates in one handler both build on the first, before the host re-renders.
  const latest = useRef(merged);
  latest.current = merged;
  const update = useCallback(
    (patch: Partial<C> | ((prev: C) => Partial<C>)) => {
      const raw = typeof patch === "function" ? patch(latest.current) : patch;
      const p = Object.fromEntries(
        Object.entries(raw).filter(([k, v]) => !Object.is((latest.current as Record<string, unknown>)[k], v)),
      ) as Partial<C>;
      if (Object.keys(p).length === 0) return;
      const next = { ...latest.current, ...p };
      latest.current = next;
      const persisted = (k: string) => setKey !== undefined && !transient.includes(k as keyof C);
      const own = Object.entries(p).filter(
        ([k]) => (controls as Record<string, unknown> | undefined)?.[k] === undefined,
      );
      const kept = own.filter(([k]) => persisted(k));
      const held = own.filter(([k]) => !persisted(k));
      if (setKey) for (const [k, v] of kept) setKey(k, v);
      if (held.length > 0) setLocal((prev) => ({ ...prev, ...Object.fromEntries(held) }));
      onControlsChange?.(next);
    },
    [controls, setKey, onControlsChange, transient],
  );
  return [merged, update];
}

const NONE: readonly never[] = [];

/** A field the host controls without `onControlsChange`: changing it has no effect, so the view
 *  shows its value read-only. */
export function isFixedControl<C extends object>(
  controls: Partial<C> | undefined,
  onControlsChange: ((next: C) => void) | undefined,
  key: keyof C,
): boolean {
  return onControlsChange === undefined && controls?.[key] !== undefined;
}

function pickOnly<C extends object>(from: Partial<C>, keys: readonly (keyof C)[]): Partial<C> {
  const out: Partial<C> = {};
  for (const k of keys) if (from[k] !== undefined) out[k] = from[k];
  return out;
}

function pickDefined<C extends object>(
  defaults: C,
  from: object | undefined,
  skip: readonly (keyof C)[] = NONE,
): Partial<C> {
  if (!from) return {};
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(defaults)) {
    if (skip.includes(k as keyof C)) continue;
    const v = (from as Record<string, unknown>)[k];
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<C>;
}
