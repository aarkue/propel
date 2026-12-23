// View-state keys renamed in @r4pm/components 0.6; panels saved before keep the old ones.
const LEGACY_VIEW_KEYS: ReadonlyMap<string, string> = new Map([
  ["workload.group", "group"],
  ["ocpnAnimation.tab", "tab"],
  ["violations.show", "show"],
  ["variantIdx", "variant"],
  ["prefixTree.color", "colorBy"],
]);

/** `viewState` with the pre-0.6 keys renamed; a current key already present wins over the old one. */
export function renameLegacyViewKeys(viewState: Record<string, unknown>): Record<string, unknown> {
  if (!Object.keys(viewState).some((k) => LEGACY_VIEW_KEYS.has(k))) return viewState;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(viewState)) {
    const next = LEGACY_VIEW_KEYS.get(k);
    if (next === undefined) out[k] = v;
    else if (!(next in viewState)) out[next] = v;
  }
  return out;
}
