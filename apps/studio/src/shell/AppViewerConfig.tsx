import { type ReactNode, useMemo } from "react";
import toast from "react-hot-toast";
import { colorForSeed } from "@r4pm/components";
import { makeColorResolver, makeFormat, registerColorKey, usePreferences } from "../stores";
import { ViewerConfigProvider, type ViewerAction } from "@r4pm/components";
import { vizTransport } from "../backends";

/** Elements that have a name and a color in the preferences. */
const NAMED_SCOPES = ["activity", "objectType"];

/** Propel-provided right-click actions on named elements. */
const APP_ACTIONS: ViewerAction[] = [
  {
    id: "copy-name",
    scope: NAMED_SCOPES,
    label: "Copy name",
    run: (t) => {
      navigator.clipboard?.writeText(t.key);
      toast.success(`Copied "${t.key}"`);
    },
  },
  {
    id: "set-color",
    scope: NAMED_SCOPES,
    label: "Set color…",
    run: (t) => {
      const input = document.createElement("input");
      input.type = "color";
      input.value =
        usePreferences.getState().colorOverrides[`${t.scope}:${t.key}`] ??
        colorForSeed(`${t.scope}:${t.key}`);
      input.addEventListener("input", () => usePreferences.getState().setColor(t.scope, t.key, input.value));
      input.click();
    },
  },
  {
    id: "reset-color",
    scope: NAMED_SCOPES,
    label: "Reset color",
    run: (t) => usePreferences.getState().clearColor(t.scope, t.key),
  },
];

/**
 * Supplies every viewer (panels + pipeline nodes) with shared colors, formatting, and right-click
 * actions from the preferences store. Viewers read this via `useViewerConfig`; explicit props still
 * override per instance.
 */
export function AppViewerConfig({ children }: { children: ReactNode }) {
  const colorOverrides = usePreferences((s) => s.colorOverrides);
  const durationStyle = usePreferences((s) => s.durationStyle);
  const alignmentStyle = usePreferences((s) => s.alignmentStyle);
  const routing = usePreferences((s) => s.dfgRouting);

  const value = useMemo(() => {
    const base = makeColorResolver(colorOverrides);
    return {
      // Record every resolved (scope, key) so the preferences editor can list all encountered
      // activities / object types. Batched; safe to call during child render.
      colorOf: (scope: string, key: string) => {
        registerColorKey(scope, key);
        return base(scope, key);
      },
      format: makeFormat({ durationStyle }),
      alignmentStyle,
      actions: APP_ACTIONS,
      viz: vizTransport,
      routing,
    };
  }, [colorOverrides, durationStyle, alignmentStyle, routing]);

  return <ViewerConfigProvider value={value}>{children}</ViewerConfigProvider>;
}
