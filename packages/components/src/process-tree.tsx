import { useCallback } from "react";
import Editor, { type LeafData, type TreeEditorProps } from "./process-tree/editor/Editor";
import { useElementHandlers } from "./viewer/element-menu";
import { useViewerConfig, type ViewerProps } from "./viewer/viewer-config";
import type { ProcessTree } from "./viz/types";

export type { ProcessTree, ProcessTreeNode, ProcessTreeOperatorType } from "./viz/types";

/** Props of {@link ProcessTreeViewer}. In the read-only viewer a click on an activity leaf calls
 *  `onSelect` with scope `"activity"` (key the activity, data `{ path }`, the leaf's child indices
 *  from the root); right-clicks open `actions` of that scope. A `nodeOverlay` handler of a node
 *  replaces these; the editable viewer emits neither. */
export interface ProcessTreeViewerProps
  extends ViewerProps<ProcessTree>,
    Pick<TreeEditorProps, "editable" | "onChange" | "nodeOverlay" | "exportKey" | "flowProps"> {}

/** Renders a rust4pm process tree, optionally editable, laid out and exported by rust4pm through
 *  `viz` (or `ViewerConfig.viz`).
 *  Honors: onSelect (activity), actions, onElementContextMenu, viz. */
export function ProcessTreeViewer(props: ProcessTreeViewerProps) {
  const { data, editable, onChange, nodeOverlay, exportKey, flowProps } = props;
  const cfg = useViewerConfig(props);
  const { handlers, menu } = useElementHandlers(cfg);
  const overlay = useCallback<NonNullable<TreeEditorProps["nodeOverlay"]>>(
    (id, d, path) => {
      const own = nodeOverlay?.(id, d, path);
      const label = (d as Partial<LeafData>).activity_label;
      if (editable || label?.type !== "Activity") return own;
      return { ...own, ...handlers({ scope: "activity", key: label.value, data: { path } }, own) };
    },
    [nodeOverlay, editable, handlers],
  );
  return (
    <>
      <Editor
        tree={data}
        editable={editable}
        onChange={onChange}
        nodeOverlay={overlay}
        exportKey={exportKey}
        viz={cfg.viz}
        flowProps={flowProps}
      />
      {menu}
    </>
  );
}
