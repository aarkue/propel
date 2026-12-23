import { lazy, Suspense } from "react";
import type { PlotParams } from "react-plotly.js";

// Root-entry views load Plotly on first render so the core bundle stays free of react-plotly.js.
const ThemedPlot = lazy(() => import("./themed-plot").then((m) => ({ default: m.ThemedPlot })));

/** `ThemedPlot` behind its own Suspense boundary; the placeholder keeps the plot's size. */
export function LazyThemedPlot(props: PlotParams) {
  const fallback = (
    <div
      className={props.className}
      style={{ ...props.style, height: props.layout?.height ?? props.style?.height }}
    />
  );
  return (
    <Suspense fallback={fallback}>
      <ThemedPlot {...props} />
    </Suspense>
  );
}
