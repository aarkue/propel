import { useCallback, useEffect, useRef, useState } from "react";

export type WorkbenchMode = "view" | "simulate" | "edit";

/** State shared by the workbenches: the current (possibly edited) net, and an edit seed taken when
 *  `mode` turns to "edit", so live edits never remount the editor. */
export function useWorkbench<T>(data: T, mode: WorkbenchMode, onNetChange?: (net: T) => void) {
  const [currentNet, setCurrentNet] = useState<T>(data);
  const seed = useRef<T>(data);
  const lastMode = useRef<WorkbenchMode | null>(null);
  if (mode === "edit" && lastMode.current !== "edit") seed.current = currentNet;
  lastMode.current = mode;

  // A new incoming net (new discovery / artifact) resets any edits.
  useEffect(() => {
    seed.current = data;
    setCurrentNet(data);
  }, [data]);

  const onNetChangeRef = useRef(onNetChange);
  onNetChangeRef.current = onNetChange;
  const handleEdit = useCallback((net: T) => {
    setCurrentNet(net);
    onNetChangeRef.current?.(net);
  }, []);

  return { currentNet, editSeed: seed.current, handleEdit };
}

/** `mode` if offered, else the first of `modes`. */
export function shownMode<M extends string>(mode: M, modes: readonly M[]): M {
  return modes.includes(mode) ? mode : (modes[0] ?? mode);
}
