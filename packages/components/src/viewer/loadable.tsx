import { Button, Callout } from "@r4pm/components/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, ErrorState } from "../feedback/ErrorState";
import { IndeterminateBar } from "../feedback/IndeterminateBar";
import { LoadingState } from "../feedback/LoadingState";
import type { ViewerProps } from "./viewer-config";

/** Fetches the data of a view for its controls. Called on mount and whenever a control the data
 *  depends on changes; `signal` aborts when a newer request supersedes this one or the view
 *  unmounts. Keep it stable (e.g., `useCallback`): a new function refetches. */
export type ViewLoader<D, C> = (controls: C, signal: AbortSignal) => Promise<D>;

/** The data of a view whose controls are engine parameters: computed by the host for the current
 *  controls (`data`), or fetched by the view (`load`). Exactly one of the two. */
export type DataOrLoad<D, C> =
  | {
      /** The result for the current controls. The host recomputes it on `onControlsChange`. */
      data: D;
      load?: never;
    }
  | {
      data?: never;
      /** Fetch the data; the view shows loading, error and retry itself, and keeps the last result
       *  while a new one loads. Makes the engine parameters interactive, except fields pinned in
       *  `controls` without `onControlsChange`. */
      load: ViewLoader<D, C>;
    };

/** Typed controls of a view: each field given is controlled, each other one kept by the view (in
 *  the view state under a `ViewStateProvider`). */
export interface ControlsProps<C> {
  /** Controlled fields; the others are kept by the view. */
  controls?: Partial<C>;
  /** Start values of fields that are not controlled, like `defaultValue` on an input. A value in
   *  the view state takes precedence. Read on the first render only. */
  defaultControls?: Partial<C>;
  /** Called with the full state on every change, controlled fields included. */
  onControlsChange?: (next: C) => void;
}

/** `A & B` for the state of a view that renders others on one view state; a key in both makes
 *  the type unusable, so a collision fails to compile. */
export type JoinControls<A, B> = [keyof A & keyof B] extends [never]
  ? A & B
  : { "key collision": keyof A & keyof B };

/** Props of a view whose controls are engine parameters (the host computes `data` for them, or the
 *  view fetches it through `load`). Their menus are interactive with `onControlsChange` or `load`,
 *  unless pinned in `controls` without `onControlsChange`; else they show the value as plain text. */
export type EngineViewProps<D, C> = Omit<ViewerProps<D>, "data"> & ControlsProps<C> & DataOrLoad<D, C>;

export interface LoadState<D> {
  /** The view fetches its data (`load`). */
  isLoad: boolean;
  data: D | undefined;
  loading: boolean;
  error: unknown;
  retry: () => void;
}

const noop = () => {};

/** `data`, or the result of `load` for the `engine` fields of `controls` (compared by value). */
export function useLoad<D, C extends object>(
  data: D | undefined,
  load: ViewLoader<D, C> | undefined,
  controls: C,
  engine: readonly (keyof C)[],
): LoadState<D> {
  const [state, setState] = useState<{ data?: D; loading: boolean; error: unknown }>({
    loading: load !== undefined,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(controls);
  latest.current = controls;
  const key = load ? JSON.stringify(engine.map((k) => controls[k])) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `attempt` trigger the refetch; the controls are read through the ref
  useEffect(() => {
    if (!load) return;
    const ac = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    load(latest.current, ac.signal).then(
      (d) => !ac.signal.aborted && setState({ data: d, loading: false, error: null }),
      (error) => !ac.signal.aborted && setState((s) => ({ ...s, loading: false, error })),
    );
    return () => ac.abort();
  }, [load, key, attempt]);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  if (!load) return { isLoad: false, data, loading: false, error: null, retry: noop };
  return { isLoad: true, data: state.data, loading: state.loading, error: state.error, retry };
}

/** Renders `children` with the loaded data. Before the first result: a loading or error state.
 *  After it: the last result, under a progress bar while reloading and an error line with retry
 *  when a reload failed. With `data` instead of `load`, just `children(data)`. */
export function LoadGate<D>({
  state,
  label,
  children,
}: {
  state: LoadState<D>;
  label?: string;
  children: (data: D) => ReactNode;
}) {
  if (!state.isLoad) return state.data === undefined ? null : children(state.data);
  if (state.data === undefined) {
    return state.error ? (
      <ErrorState error={state.error} onRetry={state.retry} />
    ) : (
      <LoadingState label={label} slowAfterMs={8000} />
    );
  }
  return (
    <div
      style={{ position: "relative", display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
    >
      {state.loading && <IndeterminateBar />}
      {state.error ? (
        <Callout.Root color="red" size="1" role="alert" style={{ margin: 8 }}>
          <Callout.Text>
            {errorMessage(state.error)}{" "}
            <Button size="1" variant="soft" color="red" onClick={state.retry}>
              Retry
            </Button>
          </Callout.Text>
        </Callout.Root>
      ) : null}
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        {children(state.data)}
      </div>
    </div>
  );
}
