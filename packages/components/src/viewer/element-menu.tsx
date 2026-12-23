import { type ReactNode, useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Floating } from "../kit/floating";
import type { ViewerAction, ViewerConfig, ViewerTarget } from "./viewer-config";

export interface ElementMenuEvent {
  clientX: number;
  clientY: number;
  preventDefault?: () => void;
}

/** Right-click handling of a view's elements from `ViewerConfig.actions` and
 *  `onElementContextMenu`: `contextMenu(scope)` is the handler for elements of that scope, or
 *  undefined when neither applies (the browser menu stays); `menu` renders the action menu. */
export function useElementMenu({
  actions,
  onElementContextMenu,
}: Pick<ViewerConfig, "actions" | "onElementContextMenu">) {
  const [open, setOpen] = useState<{
    x: number;
    y: number;
    target: ViewerTarget;
    items: ViewerAction[];
  } | null>(null);
  const contextMenu = useCallback(
    (scope: string) => {
      const items = (actions ?? []).filter(
        (a) => !a.scope || (Array.isArray(a.scope) ? a.scope.includes(scope) : a.scope === scope),
      );
      if (items.length === 0 && !onElementContextMenu) return undefined;
      return (target: ViewerTarget, e: ElementMenuEvent) => {
        e.preventDefault?.();
        onElementContextMenu?.(target, { clientX: e.clientX, clientY: e.clientY });
        if (items.length) setOpen({ x: e.clientX, y: e.clientY, target, items });
      };
    },
    [actions, onElementContextMenu],
  );
  const menu = useMemo<ReactNode>(
    () =>
      open && (
        <>
          {createPortal(
            <div
              style={{ position: "fixed", inset: 0, zIndex: 999 }}
              onClick={() => setOpen(null)}
              onContextMenu={(e) => {
                e.preventDefault();
                setOpen(null);
              }}
            />,
            document.body,
          )}
          <Floating
            x={open.x}
            y={open.y}
            style={{
              minWidth: 160,
              padding: 4,
              borderRadius: 8,
              border: "1px solid var(--gray-a5)",
              background: "var(--color-panel-solid)",
              boxShadow: "0 6px 24px rgba(0,0,0,0.15)",
              display: "flex",
              flexDirection: "column",
              gap: 2,
            }}
          >
            {open.items.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => {
                  a.run(open.target);
                  setOpen(null);
                }}
                style={{
                  textAlign: "left",
                  padding: "5px 8px",
                  borderRadius: 4,
                  border: "none",
                  background: "transparent",
                  color: "var(--gray-12)",
                  cursor: "pointer",
                  fontSize: 13,
                }}
              >
                {a.label}
              </button>
            ))}
          </Floating>
        </>
      ),
    [open],
  );
  return { contextMenu, menu };
}

/** Click and right-click handlers of an element from `onSelect`, `actions` and
 *  `onElementContextMenu`. A handler of the element's own (e.g., from an overlay) replaces the
 *  default one, so a click never fires both. */
export function useElementHandlers(cfg: Pick<ViewerConfig, "onSelect" | "actions" | "onElementContextMenu">) {
  const { contextMenu, menu } = useElementMenu(cfg);
  const { onSelect } = cfg;
  const handlers = useCallback(
    <E extends ElementMenuEvent>(
      target: ViewerTarget,
      own?: { onClick?: (e: E) => void; onContextMenu?: (e: E) => void },
    ): { onClick?: (e: E) => void; onContextMenu?: (e: E) => void } => {
      const open = contextMenu(target.scope);
      return {
        onClick: own?.onClick ?? (onSelect ? () => onSelect(target) : undefined),
        onContextMenu: own?.onContextMenu ?? (open ? (e: E) => open(target, e) : undefined),
      };
    },
    [onSelect, contextMenu],
  );
  return { handlers, menu };
}
