import { useViewerConfig, type AlignmentStyle, type KeyColorResolver } from "../viewer/viewer-config";
import { TraceAlignmentStrip, type ResolvedMove } from "./TraceAlignmentStrip";
import { DeviationAlignmentStrip } from "./DeviationAlignmentStrip";

export interface AlignmentStripProps {
  moves: ResolvedMove[];
  /** Color of an activity. Defaults to the ambient `ViewerConfig` colorOf (scope "activity"). */
  colorOf?: KeyColorResolver;
  exportKey?: string;
  variant?: AlignmentStyle;
  singleLine?: boolean;
}

/** Alignment strip that auto-switches between the two styles per `ViewerConfigProvider.alignmentStyle`;
 *  pass `variant` to force a style regardless of config. */
export function AlignmentStrip({ moves, colorOf, exportKey, variant, singleLine }: AlignmentStripProps) {
  const { alignmentStyle } = useViewerConfig({ alignmentStyle: variant });
  if ((alignmentStyle ?? "trace") === "deviation") {
    return (
      <DeviationAlignmentStrip
        moves={moves}
        colorOf={colorOf}
        exportKey={exportKey}
        singleLine={singleLine}
      />
    );
  }
  return (
    <TraceAlignmentStrip moves={moves} colorOf={colorOf} exportKey={exportKey} singleLine={singleLine} />
  );
}
